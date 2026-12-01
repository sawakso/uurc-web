/**
 * 信令隧道协议：让「中继端」（一台国内机器）代替 Worker 去连 UU 信令服务器。
 *
 * 为什么需要它：UU 会用 code=900006 / international_connect_denied 拒绝跨境连接
 * （2026-12-01 12:00 VIP 上线后开始强制，全球节点被划进 SVIP）。Cloudflare 在中国大陆
 * 没有节点，Worker 出向请求的源 IP 永远是境外，光改代码绕不过去。
 *
 * 做法：Worker 不再自己连 UU，而是把「要连谁、带什么头、发什么帧」通过一条 WebSocket
 * 隧道交给中继端；中继端从国内宽带出去连 UU，再把收到的帧原样回传。socket.io 的编解码
 * 仍然留在 DO 里，中继端只做字节搬运，不解释协议——这样逻辑只有一份，不容易跑偏。
 *
 * 帧格式统一用 JSON 文本（二进制走 base64）。信令量很小（控制消息为主），
 * 这点编码开销可以忽略，换来的是两端都能用最简单的方式读写。
 */

/** DO → 中继端 */
export type TunnelDownstreamMessage =
  | { op: "open"; id: number; url: string; headers: Record<string, string> }
  | { op: "send"; id: number; data: TunnelFrameData }
  | { op: "close"; id: number; code?: number; reason?: string };

/** 中继端 → DO */
export type TunnelUpstreamMessage =
  | { op: "open_ok"; id: number }
  | { op: "open_error"; id: number; message: string }
  | { op: "recv"; id: number; data: TunnelFrameData }
  | { op: "closed"; id: number; code?: number; reason?: string }
  | { op: "error"; id: number; message: string };

/**
 * 一帧上游数据。文本帧保留原样（socket.io 的绝大多数帧都是文本），
 * 二进制帧用 base64，避免 JSON 里要塞数组、体积翻好几倍。
 */
export type TunnelFrameData = { kind: "text"; body: string } | { kind: "binary"; body: string };

const BASE64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** 手写 base64：Workers 与 Node 的 Buffer/atob 行为不一致，自己实现最稳。 */
export function encodeBase64(bytes: Uint8Array): string {
  let output = "";
  for (let index = 0; index < bytes.length; index += 3) {
    const first = bytes[index]!;
    const second = index + 1 < bytes.length ? bytes[index + 1]! : 0;
    const third = index + 2 < bytes.length ? bytes[index + 2]! : 0;
    output += BASE64_ALPHABET[first >> 2];
    output += BASE64_ALPHABET[((first & 0x03) << 4) | (second >> 4)];
    output += index + 1 < bytes.length ? BASE64_ALPHABET[((second & 0x0f) << 2) | (third >> 6)] : "=";
    output += index + 2 < bytes.length ? BASE64_ALPHABET[third & 0x3f] : "=";
  }
  return output;
}

export function decodeBase64(value: string): Uint8Array {
  const clean = value.replace(/=+$/, "");
  const bytes = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let buffer = 0;
  let bits = 0;
  let offset = 0;
  for (const char of clean) {
    const index = BASE64_ALPHABET.indexOf(char);
    if (index < 0) continue;
    buffer = (buffer << 6) | index;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      bytes[offset++] = (buffer >> bits) & 0xff;
    }
  }
  return bytes.subarray(0, offset);
}
