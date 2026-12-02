#!/usr/bin/env node
/**
 * UU 信令中继（跑在国内的机器上）。
 *
 * 背景：2026-12-01 12:00 UU 上线 VIP 后，「全球远控节点」变成 SVIP 权益，服务端开始
 * 按源 IP 拒绝跨境连接（code=900006 / international_connect_denied）。我们的后端在
 * Cloudflare Workers 上，中国大陆没有节点，出口永远是境外，所以必须有一台国内机器
 * 代替它去连 UU。
 *
 * 这个进程做两件事：
 *   1. 主动连到 Worker 的隧道端点（家宽没公网 IP，只能由内向外建连）；
 *   2. 收到「去连某某信令服务器」的指令后，用国内宽带建一条到 UU 的 WebSocket，
 *      并把两边的帧原样搬运。
 *
 * 它不解释 socket.io 协议——编解码仍然在 DO 里，这样逻辑只有一份。
 *
 * 用法：
 *   UURC_TUNNEL_TOKEN=<口令> node relay/relay.mjs
 * 或者把口令写进 relay/config.json（已 gitignore）：
 *   { "token": "...", "url": "wss://uurc.sawakso.com/api/share/tunnel" }
 */

import { appendFileSync, existsSync, readFileSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import WebSocket from "ws";

const here = dirname(fileURLToPath(import.meta.url));

function readConfig() {
  const defaults = {
    url: "wss://uurc.sawakso.com/api/share/tunnel",
    token: process.env.UURC_TUNNEL_TOKEN?.trim() ?? "",
    // 隧道断开后的重连间隔（毫秒），按指数增长到上限。
    reconnectBaseMs: 3000,
    reconnectMaxMs: 30000,
    // 隧道保活：Cloudflare 会回收长时间完全静默的连接。
    pingIntervalMs: 25000,
    logFrames: process.env.UURC_RELAY_LOG_FRAMES === "1",
  };

  const file = join(here, "config.json");
  if (!existsSync(file)) return defaults;

  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    return {
      ...defaults,
      ...(typeof parsed.url === "string" && parsed.url.trim() ? { url: parsed.url.trim() } : {}),
      ...(typeof parsed.token === "string" && parsed.token.trim() ? { token: parsed.token.trim() } : {}),
    };
  } catch (error) {
    console.error(`[relay] config.json 读不出来，忽略：${error.message}`);
    return defaults;
  }
}

const config = readConfig();

if (!config.token) {
  console.error("[relay] 缺少隧道口令。两种给法：");
  console.error("  A. 环境变量：UURC_TUNNEL_TOKEN=xxx node relay/relay.mjs");
  console.error('  B. relay/config.json 里写 { "token": "xxx" }');
  process.exit(1);
}

/** 隧道里活的「上游连接」：id -> { socket, timer } */
const upstreams = new Map();

let tunnel = null;
let reconnectDelay = config.reconnectBaseMs;
let shuttingDown = false;

/**
 * 日志自己写文件，不靠 shell 重定向。
 *
 * 原因：计划任务原来用 `cmd.exe /c start-relay.cmd` 起进程，而 cmd 对 LF 换行
 * 的批处理解析有 bug（会把重定向后的首个字符吃掉，"relay.mjs" 变 "elay.mjs"），
 * 结果 node 从来没起来过。改成任务直接执行 node，日志由进程自己落盘。
 */
const LOG_FILE = join(here, "relay.log");
const LOG_MAX_BYTES = 5 * 1024 * 1024;

function rotateLogIfNeeded() {
  try {
    if (statSync(LOG_FILE).size > LOG_MAX_BYTES) {
      renameSync(LOG_FILE, join(here, "relay.log.1"));
    }
  } catch {
    // 文件还不存在，第一次写的时候自然就创建了。
  }
}

function log(...args) {
  const line = `${new Date().toISOString()} [relay] ${args.join(" ")}`;
  console.log(line);
  try {
    rotateLogIfNeeded();
    appendFileSync(LOG_FILE, `${line}\n`, "utf8");
  } catch {
    // 写不了日志不能影响中继本身。
  }
}

function connectTunnel() {
  if (shuttingDown) return;
  log(`连接隧道 ${config.url}`);

  const socket = new WebSocket(config.url, {
    headers: {
      "x-uurc-tunnel-token": config.token,
      // Cloudflare 认这个 User-Agent 之外的都无所谓，显式写一个方便在日志里区分。
      "user-agent": "uurc-signal-relay/1.0",
    },
    handshakeTimeout: 15000,
  });

  tunnel = socket;
  let alive = false;

  socket.on("open", () => {
    alive = true;
    reconnectDelay = config.reconnectBaseMs;
    log("隧道已建立");
  });

  socket.on("message", (raw, isBinary) => {
    if (isBinary) return;
    let message;
    try {
      message = JSON.parse(raw.toString("utf8"));
    } catch {
      log("收到无法解析的指令，丢弃");
      return;
    }
    handleCommand(message);
  });

  socket.on("pong", () => {
    alive = true;
  });

  const keepAlive = setInterval(() => {
    if (socket.readyState !== WebSocket.OPEN) return;
    if (!alive) {
      log("隧道心跳丢失，主动断开重连");
      try {
        socket.terminate();
      } catch {
        /* ignore */
      }
      return;
    }
    alive = false;
    try {
      socket.ping();
    } catch {
      /* ignore */
    }
  }, config.pingIntervalMs);

  socket.on("close", (code, reason) => {
    clearInterval(keepAlive);
    if (tunnel === socket) tunnel = null;
    closeAllUpstreams("tunnel closed");
    if (shuttingDown) return;
    log(`隧道断开 code=${code} reason=${reason?.toString() || ""}，${Math.round(reconnectDelay / 1000)}s 后重连`);
    setTimeout(connectTunnel, reconnectDelay);
    reconnectDelay = Math.min(reconnectDelay * 2, config.reconnectMaxMs);
  });

  socket.on("error", (error) => {
    // close 事件一定会跟着来，这里只记一行，避免刷屏。
    log(`隧道错误：${error.message}`);
  });
}

function sendTunnel(message) {
  if (!tunnel || tunnel.readyState !== WebSocket.OPEN) {
    throw new Error("隧道未连接");
  }
  tunnel.send(JSON.stringify(message));
}

function handleCommand(message) {
  switch (message.op) {
    case "open":
      openUpstream(message);
      break;
    case "send":
      forwardToUpstream(message);
      break;
    case "close":
      closeUpstream(message.id, message.code, message.reason);
      break;
    default:
      log(`未知指令 ${message.op}`);
  }
}

function openUpstream({ id, url, headers }) {
  closeUpstream(id, 1000, "reopen");
  log(`#${id} 连接上游 ${url}`);

  const socket = new WebSocket(url, {
    headers,
    handshakeTimeout: 15000,
    // UU 的信令帧很小，但 SDP 偶尔会大；给足上限免得被 ws 默认值截断。
    maxPayload: 16 * 1024 * 1024,
    perMessageDeflate: false,
  });
  upstreams.set(id, socket);
  let opened = false;

  socket.on("open", () => {
    opened = true;
    log(`#${id} 上游已连上`);
    try {
      sendTunnel({ op: "open_ok", id });
    } catch (error) {
      log(`#${id} 回传 open_ok 失败：${error.message}`);
    }
  });

  socket.on("message", (data, isBinary) => {
    try {
      sendTunnel({
        op: "recv",
        id,
        data: isBinary
          ? { kind: "binary", body: data.toString("base64") }
          : { kind: "text", body: data.toString("utf8") },
      });
      if (config.logFrames) {
        log(`#${id} ← ${isBinary ? `${data.length}B` : JSON.stringify(data.toString("utf8")).slice(0, 160)}`);
      }
    } catch (error) {
      log(`#${id} 回传失败：${error.message}`);
    }
  });

  socket.on("close", (code, reason) => {
    upstreams.delete(id);
    log(`#${id} 上游关闭 code=${code} reason=${reason?.toString() || ""}`);
    try {
      sendTunnel({ op: "closed", id, code, reason: reason?.toString() ?? "" });
    } catch {
      // 隧道也没了，DO 那边会随隧道断开一起清理。
    }
  });

  socket.on("error", (error) => {
    log(`#${id} 上游错误：${error.message}`);
    if (!opened) {
      try {
        sendTunnel({ op: "open_error", id, message: error.message });
      } catch {
        /* ignore */
      }
    } else {
      try {
        sendTunnel({ op: "error", id, message: error.message });
      } catch {
        /* ignore */
      }
    }
  });
}

function forwardToUpstream({ id, data }) {
  const socket = upstreams.get(id);
  if (!socket || socket.readyState !== WebSocket.OPEN) return;
  const payload = data?.kind === "binary" ? Buffer.from(data.body, "base64") : String(data?.body ?? "");
  socket.send(payload);
  if (config.logFrames) {
    log(`#${id} → ${data?.kind === "binary" ? `${payload.length}B` : JSON.stringify(payload).slice(0, 160)}`);
  }
}

function closeUpstream(id, code, reason) {
  const socket = upstreams.get(id);
  if (!socket) return;
  upstreams.delete(id);
  try {
    socket.close(code ?? 1000, reason ?? "closed by gateway");
  } catch {
    /* ignore */
  }
}

function closeAllUpstreams(reason) {
  for (const [id] of upstreams) {
    closeUpstream(id, 1001, reason);
  }
}

process.on("SIGINT", () => {
  shuttingDown = true;
  log("收到 SIGINT，退出");
  closeAllUpstreams("relay shutdown");
  tunnel?.close(1000, "relay shutdown");
  setTimeout(() => process.exit(0), 500);
});

process.on("unhandledRejection", (error) => {
  log(`未处理的 rejection：${error instanceof Error ? error.message : String(error)}`);
});

connectTunnel();

// 进程活着就等于隧道在线，交给 ws 的 close/error 去驱动重连。
setInterval(() => {
  log(`存活检查：隧道=${tunnel?.readyState === WebSocket.OPEN ? "open" : "down"} 上游=${upstreams.size}`);
}, 5 * 60 * 1000);
