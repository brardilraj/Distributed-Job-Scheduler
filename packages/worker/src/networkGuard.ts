import dns from "node:dns";
import net from "node:net";

const blocked = new net.BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, includes cloud metadata services
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as const) {
  blocked.addSubnet(network, prefix, "ipv4");
}
for (const [network, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96],
  ["fc00::", 7],
  ["fe80::", 10],
  ["ff00::", 8],
] as const) {
  blocked.addSubnet(network, prefix, "ipv6");
}

/** True for loopback, private, link-local and other addresses that are not public. */
export function isPrivateAddress(address: string): boolean {
  const family = net.isIP(address);
  if (family === 0) return true; // not an address at all: refuse it
  return blocked.check(address, family === 6 ? "ipv6" : "ipv4");
}

export class BlockedTargetError extends Error {
  constructor(host: string, address: string) {
    super(
      `Blocked request to private address ${address}${host === address ? "" : ` (${host})`}. ` +
        `Set ALLOW_PRIVATE_NETWORK_TARGETS=true to allow this in development.`
    );
    this.name = "BlockedTargetError";
  }
}

/**
 * A DNS lookup that refuses private addresses. It is used for the connection
 * itself, not as a check beforehand, so a name cannot resolve to a public
 * address for the check and to a private one for the request.
 */
export const publicOnlyLookup: net.LookupFunction = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, "", 0);
    const bad = addresses.find((a) => isPrivateAddress(a.address));
    if (bad) return callback(new BlockedTargetError(hostname, bad.address), "", 0);
    if (options.all) return callback(null, addresses);
    const first = addresses[0]!;
    callback(null, first.address, first.family);
  });
};
