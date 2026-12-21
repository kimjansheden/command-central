import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Uses the installed bridge's identity, receipt and verifier discovery contracts.
const [root, action, ...ids] = process.argv.slice(2);
const load = (file) => import(pathToFileURL(path.join(root, file)).href);
try {
  if (action === 'role') {
    const bindings = await load('../command-chain/scripts/bindings.mjs');
    const roles = await load('../command-chain/scripts/roles.mjs');
    const identity = bindings.readBindingIdentity(
      process.env.COMMAND_CHAIN_REGISTRY_ROOT ?? bindings.defaultRegistryRoot(),
      ids[0],
    );
    console.log(
      JSON.stringify({
        role: identity ? roles.getRole(identity.role).name : 'Assistant',
      }),
    );
  } else if (action === 'receipts') {
    const mailbox = await load('scripts/bridge_mailbox.mjs');
    const receipts = await Promise.all(
      ids.map(async (id) => {
        const receipt = await mailbox.readReceipt(id);
        return {
          id,
          status:
            receipt?.status === 'delivered'
              ? 'delivered'
              : receipt
                ? 'undeliverable'
                : 'pending',
        };
      }),
    );
    console.log(JSON.stringify(receipts));
  } else if (action === 'publish-operator-verifier') {
    const verifier = await load('scripts/operator_order.mjs');
    await verifier.publishOperatorVerifier(ids[0]);
  } else throw new Error('Invalid metadata request');
} catch {
  console.log(JSON.stringify({ error: 'Bridge metadata unavailable' }));
  process.exitCode = 1;
}
