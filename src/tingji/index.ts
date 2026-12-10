/**
 * 东方听记模块唯一出口：消费方只 `import { ... } from "./tingji"`。
 */
export { TingjiClient } from "./client.ts";
export type {
	TingjiClientDeps,
	TingjiHttpAdapter,
	TingjiBinaryAdapter,
	TingjiHttpRequest,
	TingjiHttpResponse,
	TingjiHttpBinaryResponse,
} from "./client.ts";
export {
	buildLocalDateWindow,
	formatLocalDate,
	formatTimestamp,
	parseTranscriptData,
	renderTranscriptMarkdown,
} from "./client.ts";
export { buildGatewaySignHeaders, md5Hex } from "./signing.ts";
export type { SignHeaders, SignInput } from "./signing.ts";
export {
	AUDIO_PROCESS_STATUS_TEXT,
	AudioProcessStatus,
	CHANNEL_APP_ID,
	CHANNEL_APP_SECRET,
	DATA_SCOPE_CODE,
	DEFAULT_TINGJI_SETTINGS,
	TingjiError,
} from "./types.ts";
export type {
	AudioDownloadInfo,
	DataScope,
	ListQuery,
	TingjiDetail,
	TingjiListItem,
	TingjiListResult,
	TingjiSettings,
	TingjiTranscriptResult,
	TingjiTranscriptSegment,
} from "./types.ts";
