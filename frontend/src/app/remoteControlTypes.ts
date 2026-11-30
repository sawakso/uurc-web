import type { RemoteAssistanceControlMode, RoomJoinKind } from "@uurc/shared/types";

import type { BrowserRemoteVideoElementSample } from "../remote/browserRemoteSession.js";

export type BusyAction =
  | "status"
  | "import"
  | "export"
  | "send-mobile-code"
  | "mobile-login"
  | "devices"
  | "assistance"
  | "join"
  | "logout"
  | "signal-start"
  | "signal-stop"
  | "browser-remote-start"
  | "reconnect"
  | "clipboard-read"
  | "signal-events"
  | null;

export type SdpTransportMode = "gzip" | "plain";
/**
 * 网络路径策略：
 * - auto：不表态，由 UU 服务端决定（ack 里 force_relay 为真就走中转）
 * - relay：强制 TURN 中转（local candidate 只有 relay）
 * - direct：忽略服务端的 force_relay，强制允许 host/srflx 直连
 *
 * direct 存在的理由：服务端有时会在一段时间后把同一台设备判成“必须中转”，
 * 但那台机器的 P2P 其实是通的（之前一直是几毫秒直连）。这时忽略 ack 的
 * force_relay 让浏览器自己打洞，往往能回到直连。
 */
export type ConnectionRouteMode = "auto" | "relay" | "direct";
export type RemoteStageViewMode = "fit" | "fill";

export type RoomJoinContext = {
  kind: RoomJoinKind;
  deviceId: string;
  forceJoin: boolean;
  occupiedAtJoin: boolean;
  connectId?: string;
  connectCodeProvided?: boolean;
  controlId?: string;
  controlMode?: RemoteAssistanceControlMode | null;
  deviceName?: string;
  targetPlatform?: number;
};

export type RemoteVideoStream = {
  id: string;
  stream: MediaStream;
};

export type RemoteVideoSourceInfo = {
  id: string;
  index: number;
  resolution: string;
  hasSignal: boolean;
};

export type RemoteConnectionQualityState = "pending" | "good" | "warn" | "bad";

export type RemoteConnectionQuality = {
  state: RemoteConnectionQualityState;
  title: string;
  detail: string;
  metrics: RemoteConnectionQualityMetric[];
};

export type RemoteConnectionQualityMetric = {
  label: string;
  value: string;
};

export type NextAction = {
  label: string;
  detail: string;
  disabled: boolean;
};

export type RemoteVideoSamplesById = Record<string, BrowserRemoteVideoElementSample>;

export const SELF_DEVICE_BLOCKED_REASON = "不能控制当前设备。";

// 远控输入方式。
// native（默认）：只发物理按键，且本地焦点放在不可编辑的画面上——浏览器只在可编辑元素上
//   启动输入法合成，所以本机输入法完全不介入，字母原样送到被控机，由**被控机自己的输入法**
//   组字出候选。这是"在被控机上打中文"的唯一可行方式。
// text：把字符整段上屏（text_input），大小写精确，但绕过被控端输入法，只能打本机已经上屏的文字。
export type RemoteInputMode = "native" | "text";
