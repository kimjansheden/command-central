import { readFile } from 'node:fs/promises';
import type { CentralConfig } from './config';
import type { OrdersCommand, OrdersView } from '../shared/orders';
import { orderInventory } from './orderOwners';
import { orderScanState, startOrderScan } from './orderScanner';
import {
  withOrders,
  orderRows,
  orderSources,
  orderSettings,
  orderRegisters,
  reminderRows,
  putOrderMeta,
  saveManualOrder,
  mergeOrders,
} from './orderStore';
import { importOrders } from './orderImport';
import { orderProvenance, registerOriginals } from './orderEvidence';
import { chooseOrderRegister } from './orderLocation';
import {
  orderReminderState,
  queueOrderReminder,
  readOrderReminder,
  reminderScope,
} from './orderReminders';
import { registerOrder, reportOrders } from './orderReports';

/** Orders use short SQLite transactions independent of the chat mutation lock. */
export async function orderAction(
  config: CentralConfig,
  command: OrdersCommand,
): Promise<unknown> {
  switch (command.kind) {
    case 'inspect':
      return withOrders(config, (db) => {
        const order = orderRows(db).find(
          (order) => order.id === command.orderId,
        );
        if (!order) throw new Error('Beställningen saknas.');
        return orderProvenance(db, [order]);
      });
    case 'scan':
      return startOrderScan(config);
    case 'settings':
      withOrders(config, (db) =>
        putOrderMeta(db, 'settings', command.settings),
      );
      return orderSettings(config);
    case 'save':
      return saveManualOrder(config, command);
    case 'merge':
      mergeOrders(config, command.ids, command.targetId);
      return { ok: true };
    case 'import':
      return {
        imported: importOrders(
          config,
          command,
          (await orderInventory(config)).chats,
        ),
      };
    case 'remind':
      return queueOrderReminder(config, command);
    case 'coordinate':
      return queueOrderReminder(config, {
        requestId: command.requestId,
        ownerKey: command.coordinatorKey,
        orderIds: command.orderIds,
        purpose: 'coordinator',
        link: command.link,
      });
    case 'receipt':
      return readOrderReminder(config, command.requestId);
    case 'handoff': {
      const receipt = readOrderReminder(config, command.requestId);
      if (!receipt?.handoffPath) throw new Error('Underlaget saknas');
      return JSON.parse(await readFile(receipt.handoffPath, 'utf8')) as unknown;
    }
    case 'preview':
      return reminderScope(
        withOrders(config, orderRows),
        command.ownerKey,
        command.orderIds,
      );
    case 'location':
      return chooseOrderRegister(config, command.directory);
    case 'list':
      return readOrdersView(config);
    case 'report':
      return reportOrders(
        config,
        command,
        (await orderInventory(config)).chats,
      );
    case 'register':
      return registerOrder(
        config,
        command,
        (await orderInventory(config)).chats,
      );
  }
}

/** Read-only workspace projection clips display excerpts while durable evidence remains intact in the collection. */
export async function readOrdersView(
  config: CentralConfig,
): Promise<OrdersView> {
  const inventory = await orderInventory(config);
  const view: OrdersView = {
    ...withOrders(config, (db) => {
      const orders = orderRows(db);
      const registers = orderRegisters(db);
      const receipts = reminderRows(db);
      return {
        orders,
        registers,
        originals: registers.flatMap((register) =>
          registerOriginals(db, register, orders),
        ),
        sources: orderSources(db, [
          ...new Set(orders.flatMap((order) => order.sourceKeys)),
        ]).map((source) => ({
          ...source,
          text: source.text.slice(0, 2000),
          truncated: source.truncated || source.text.length > 2000,
        })),
        receipts: receipts.map((row) => orderReminderState(config, row)),
      };
    }),
    owners: inventory.owners,
    settings: orderSettings(config),
    scan: orderScanState(config),
    registerDir: config.orderRegisterDir,
  };
  if (inventory.errors.length)
    view.scan.error = `Otillgängliga källor: ${inventory.errors.join(', ')}`;
  return view;
}
