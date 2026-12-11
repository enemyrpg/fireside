/**
 * In place of a value the plugin didn't send (inventory and equipment are
 * optional in a bank snapshot): unknown, so never shown as 0.
 */
export function NotSent() {
  return <span className="font-normal text-text-3">Not sent</span>;
}
