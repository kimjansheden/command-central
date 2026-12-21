import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Substitute network and credential storage; run the production PowerShell query unchanged.
const harness = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Net;
public static class CentralCredential {
  public static bool Saved = false;
  public static NetworkCredential Read(string target) { return null; }
  public static void Save(string target, string username, string password) { Saved = true; }
}
public class QueryResponse { public int StatusCode = 401; }
public class QueryFailure : Exception { public QueryResponse Response = new QueryResponse(); }
'@
function Add-Type { param($TypeDefinition) }
$script:reads = 0
function Invoke-RestMethod {
  param($Uri, $Method, $Body, $ContentType, $Credential, [switch]$UseDefaultCredentials, $Headers, $TimeoutSec, $MaximumRedirection, [switch]$UseBasicParsing, $ErrorAction)
  if ($env:CENTRAL_QUERY_MODE -eq 'unauthenticated') { throw [QueryFailure]::new() }
  if ($MaximumRedirection -ne 0) { throw 'Redirects must be disabled' }
  if ($Uri -like '*wiql*') {
    if ($Method -ne 'Post' -or $Body -notmatch '\\[System.AssignedTo\\] = @Me' -or $Body -notmatch '\\[System.TeamProject\\] = @project') { throw 'Expected assigned WIQL SELECT' }
    if ($env:CENTRAL_QUERY_MODE -eq 'html') { return '<html>Sign in</html>' }
    return @{ workItems = @(1..201 | ForEach-Object { @{ id = $_ } }) }
  }
  if ($Method -ne 'Get' -or $Uri -notmatch '/_apis/wit/workitems\\?ids=([0-9,]+)&fields=') { throw 'Expected read-only work-item batch' }
  $script:reads++
  $ids = $Matches[1].Split(',')
  if ($ids.Count -gt 200) { throw 'Batch exceeds ADO limit' }
  if ($env:CENTRAL_QUERY_MODE -eq 'incomplete') { $ids = @() }
  return @{ value = @($ids | ForEach-Object { @{ id = [int]$_; fields = @{ 'System.Title' = 'Invented title'; 'System.State' = 'Active'; 'System.WorkItemType' = 'Task'; 'System.TeamProject' = 'Invented project' } } }) }
}
. $env:CENTRAL_QUERY_SCRIPT
@{ saved = [CentralCredential]::Saved; reads = $script:reads; failure = if ($Error.Count) { $Error[0].Exception.Message } else { '' } } | ConvertTo-Json -Compress
`;

for (const mode of ['complete', 'unauthenticated', 'html', 'incomplete']) {
  test(
    `Windows ADO adapter ${mode}: bounded read-only queries and credential persistence`,
    { skip: process.platform !== 'win32' },
    async () => {
      const temporary = await mkdtemp(
        path.join(os.tmpdir(), 'central-ado-query-test-'),
      );
      try {
        const wrapper = path.join(temporary, 'query-harness.ps1');
        await writeFile(wrapper, harness);
        const result = spawnSync(
          'powershell.exe',
          ['-NoProfile', '-NonInteractive', '-File', wrapper],
          {
            windowsHide: true,
            encoding: 'utf8',
            timeout: 30000,
            env: {
              ...process.env,
              CENTRAL_QUERY_MODE: mode,
              CENTRAL_QUERY_SCRIPT: fileURLToPath(
                new URL('../scripts/assigned-work-items.ps1', import.meta.url),
              ),
            },
            input: JSON.stringify({
              connection: {
                collectionUrl: 'https://ado.example.test/Collection',
                project: 'Invented project',
                credentialTarget: 'Invented target',
              },
              username: 'EXAMPLE\\operator',
              password: 'invented-adapter-test-password',
            }),
          },
        );
        assert.equal(result.status, 0, result.stderr);
        const [response, audit] = result.stdout
          .trim()
          .split(/\r?\n/u)
          .map((line) => JSON.parse(line));
        assert.equal(
          response.status,
          mode === 'complete'
            ? 'ready'
            : mode === 'unauthenticated'
              ? 'auth-required'
              : 'error',
          audit.failure,
        );
        assert.equal(response.items.length, mode === 'complete' ? 201 : 0);
        assert.equal(audit.saved, mode === 'complete');
        if (mode === 'complete') assert.equal(audit.reads, 2);
        assert.ok(!result.stdout.includes('invented-adapter-test-password'));
      } finally {
        assert.equal(
          path.dirname(path.resolve(temporary)),
          path.resolve(os.tmpdir()),
        );
        assert.ok(
          path.basename(temporary).startsWith('central-ado-query-test-'),
        );
        await rm(temporary, { recursive: true, force: true });
      }
    },
  );
}

test(
  'Windows credential storage round-trips an isolated invented credential and removes it afterward',
  { skip: process.platform !== 'win32' },
  async () => {
    const temporary = await mkdtemp(
      path.join(os.tmpdir(), 'central-keychain-test-'),
    );
    const target = `CommandCentral:test:${path.basename(temporary)}`;
    const wrapper = path.join(temporary, 'keychain.ps1');
    await writeFile(
      wrapper,
      `
    function Invoke-RestMethod { return @{ workItems = @() } }
    try {
      . $env:CENTRAL_QUERY_SCRIPT
      $stored = [CentralCredential]::Read($inputRecord.connection.credentialTarget)
      if (-not $stored -or $stored.UserName -ne $inputRecord.username -or $stored.Password -ne $inputRecord.password) { throw 'Credential round-trip failed' }
    } finally {
      Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class TestCredentialCleanup { [DllImport("advapi32", EntryPoint="CredDeleteW", CharSet=CharSet.Unicode)] public static extern bool Delete(string target, int type, int flags); }'
      if (-not [TestCredentialCleanup]::Delete($inputRecord.connection.credentialTarget, 1, 0)) { throw 'Isolated credential cleanup failed' }
    }
  `,
    );
    try {
      const result = spawnSync(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-File', wrapper],
        {
          windowsHide: true,
          encoding: 'utf8',
          timeout: 30000,
          env: {
            ...process.env,
            CENTRAL_QUERY_SCRIPT: fileURLToPath(
              new URL('../scripts/assigned-work-items.ps1', import.meta.url),
            ),
          },
          input: JSON.stringify({
            connection: {
              collectionUrl: 'https://ado.example.test/Collection',
              project: '',
              credentialTarget: target,
            },
            username: 'EXAMPLE\\invented-test-identity',
            password: 'invented-roundtrip-test-password',
          }),
        },
      );
      assert.equal(result.status, 0, result.stderr);
      assert.equal(JSON.parse(result.stdout).status, 'ready');
    } finally {
      assert.equal(
        path.dirname(path.resolve(temporary)),
        path.resolve(os.tmpdir()),
      );
      assert.ok(path.basename(temporary).startsWith('central-keychain-test-'));
      await rm(temporary, { recursive: true, force: true });
    }
  },
);
