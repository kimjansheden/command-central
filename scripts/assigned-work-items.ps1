# Read-only ADO queries. Credentials enter through stdin and persist only in Windows Credential Manager.
$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$inputRecord = [Console]::In.ReadToEnd() | ConvertFrom-Json

Add-Type -TypeDefinition @'
using System;
using System.Net;
using System.Runtime.InteropServices;
using System.Text;
public static class CentralCredential {
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)]
  struct Credential {
    public int Flags, Type;
    public string TargetName, Comment;
    public long LastWritten;
    public int CredentialBlobSize;
    public IntPtr CredentialBlob;
    public int Persist, AttributeCount;
    public IntPtr Attributes;
    public string TargetAlias, UserName;
  }
  [DllImport("advapi32", EntryPoint="CredReadW", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool ReadNative(string target, int type, int flags, out IntPtr value);
  [DllImport("advapi32", EntryPoint="CredWriteW", CharSet=CharSet.Unicode, SetLastError=true)]
  static extern bool WriteNative(ref Credential value, int flags);
  [DllImport("advapi32")] static extern void CredFree(IntPtr value);
  public static NetworkCredential Read(string target) {
    IntPtr pointer;
    if (!ReadNative(target, 1, 0, out pointer)) {
      int error = Marshal.GetLastWin32Error();
      if (error == 1168) return null;
      throw new System.ComponentModel.Win32Exception(error);
    }
    try {
      var value = (Credential)Marshal.PtrToStructure(pointer, typeof(Credential));
      return new NetworkCredential(value.UserName, Marshal.PtrToStringUni(value.CredentialBlob, value.CredentialBlobSize / 2));
    } finally { CredFree(pointer); }
  }
  public static void Save(string target, string username, string password) {
    IntPtr secret = Marshal.StringToCoTaskMemUni(password);
    try {
      var value = new Credential { Type=1, TargetName=target, UserName=username,
        CredentialBlob=secret, CredentialBlobSize=Encoding.Unicode.GetByteCount(password), Persist=2 };
      if (!WriteNative(ref value, 0)) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
    } finally { Marshal.ZeroFreeCoTaskMemUnicode(secret); }
  }
}
'@

try {
    $baseUrl = $inputRecord.connection.collectionUrl.TrimEnd('/')
    $target = $inputRecord.connection.credentialTarget
    if (-not $target) { $target = "CommandCentral:ADO:$baseUrl" }
    $credential = $null
    if ($inputRecord.username -and $inputRecord.password) {
        $secret = [Net.NetworkCredential]::new('', $inputRecord.password).SecurePassword
        $credential = [pscredential]::new($inputRecord.username, $secret)
    } else {
        $saved = [CentralCredential]::Read($target)
        if ($saved) { $credential = [pscredential]::new($saved.UserName, $saved.SecurePassword) }
    }
    $options = @{ UseBasicParsing = $true; MaximumRedirection = 0; TimeoutSec = 60; ErrorAction = 'Stop'; Headers = @{ Accept = 'application/json' } }
    if ($credential) { $options.Credential = $credential } else { $options.UseDefaultCredentials = $true }
    $projectPath = if ($inputRecord.connection.project) { '/' + [uri]::EscapeDataString($inputRecord.connection.project) } else { '' }
    $projectFilter = if ($projectPath) { ' AND [System.TeamProject] = @project' } else { '' }
    $query = @{ query = "SELECT [System.Id] FROM WorkItems WHERE [System.AssignedTo] = @Me$projectFilter ORDER BY [System.Id] DESC" } | ConvertTo-Json -Compress
    # WIQL POST executes a SELECT; it never creates or updates a work item.
    $idsResponse = Invoke-RestMethod @options -Uri "$baseUrl$projectPath/_apis/wit/wiql?api-version=7.0" -Method Post -ContentType 'application/json' -Body $query
    if ($null -eq $idsResponse.workItems) { throw 'Invalid work-item response' }
    $items = @()
    $ids = @($idsResponse.workItems | ForEach-Object { $_.id })
    for ($offset = 0; $offset -lt $ids.Count; $offset += 200) {
        $last = [Math]::Min($offset + 199, $ids.Count - 1)
        $batch = $ids[$offset..$last] -join ','
        $fields = 'System.Id,System.Title,System.State,System.WorkItemType,System.TeamProject'
        $response = Invoke-RestMethod @options -Uri "$baseUrl/_apis/wit/workitems?ids=$batch&fields=$fields&api-version=7.0" -Method Get
        if (@($response.value).Count -ne ($last - $offset + 1)) { throw 'Incomplete work-item response' }
        foreach ($item in $response.value) {
            $items += @{ id = $item.id; title = $item.fields.'System.Title'; state = $item.fields.'System.State'; type = $item.fields.'System.WorkItemType'; project = $item.fields.'System.TeamProject' }
        }
    }
    if ($inputRecord.password) { [CentralCredential]::Save($target, $inputRecord.username, $inputRecord.password) }
    @{ status = 'ready'; items = @($items) } | ConvertTo-Json -Depth 6 -Compress
} catch {
    $code = 0
    if ($_.Exception.Response) { $code = [int]$_.Exception.Response.StatusCode }
    $status = if ($code -eq 401 -or $code -eq 403) { 'auth-required' } else { 'error' }
    @{ status = $status; items = @() } | ConvertTo-Json -Compress
}
