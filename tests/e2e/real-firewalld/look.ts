import { BROWSER_DOOR_PORT } from "../../../src/shared/browsers";
import { browserFirewallWords, firewallWords } from "../../../src/shared/devices";
import { ownBrowserFirewallLook, ownFirewallLook } from "../../../src/core/devices/firewall";
async function main() {
  const connection = (await ownFirewallLook()?.()) ?? null;
  const browsers = (await ownBrowserFirewallLook()?.(BROWSER_DOOR_PORT)) ?? null;
  const words = connection ? firewallWords(connection, browsers ?? undefined) : browsers ? browserFirewallWords(browsers) : null;
  console.log(JSON.stringify({ connection, browsers, words }));
}
void main();
