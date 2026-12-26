// Addresses of this computer's own networks. The web UI answers nothing else, so a machine that also has a public
// address does not offer its login to the internet.

export function isPrivateAddress(address: string | undefined): boolean {
  if (!address) return false
  const a = address.toLowerCase().replace(/^::ffff:(?=\d+\.)/, '')
  const v4 = /^(\d+)\.(\d+)\.\d+\.\d+$/.exec(a)
  if (v4) {
    const [x, y] = [Number(v4[1]), Number(v4[2])]
    return x === 10 || x === 127 || (x === 172 && y >= 16 && y <= 31) || (x === 192 && y === 168) ||
      (x === 169 && y === 254) || (x === 100 && y >= 64 && y <= 127) // Tailscale's range
  }
  // Loopback, link-local and unique local (which covers Tailscale's fd7a:115c:a1e0::/48).
  return a === '::1' || /^fe[89ab][0-9a-f]:/.test(a) || /^f[cd][0-9a-f]{2}:/.test(a)
}
