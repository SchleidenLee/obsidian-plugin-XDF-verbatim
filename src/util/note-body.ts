/**
 * 笔记正文的纯 markdown 处理（不依赖 Obsidian，便于单测）：
 * - 播放器行 / 逐字稿链接行的识别、插入与剥离
 * - 从逐字稿 md 回填整理输入
 */

/** 单行音频播放器嵌入：`![[xxx.webm|mp3|m4a]]` 或带别名 */
export const PLAYER_LINE_RE = /^!\[\[[^\]]+\.(?:webm|mp3|m4a)(?:\|[^\]]*)?\]\]$/i;

/** 导入时写入的逐字稿链接：`- [[... 逐字稿.md|📝 转写逐字稿]]` */
export const TRANSCRIPT_LINK_LABEL = "📝 转写逐字稿";

const TRANSCRIPT_LINK_LINE_RE = /^[-*]\s*\[\[[^\]]*逐字稿\.md(?:\|[^\]]*)?\]\]$/;

/** 是否为本插件写入的逐字稿链接行 */
export function isTranscriptLinkLine(line: string): boolean {
	return TRANSCRIPT_LINK_LINE_RE.test(line.trim());
}

/** 内容里是否已有指向 fileName 的 wikilink（`[[x]]` 或 `[[x|...]]`） */
function hasWikiLink(content: string, fileName: string): boolean {
	return content.includes(`[[${fileName}]]`) || content.includes(`[[${fileName}|`);
}

/**
 * 在播放器嵌入行下方插入一条指向逐字稿的链接；没有播放器时置顶。
 * 已存在同一文件链接则原样返回（幂等）。
 */
export function insertTranscriptLinkBelowPlayer(
	body: string,
	fileName: string,
	label = TRANSCRIPT_LINK_LABEL,
): string {
	if (hasWikiLink(body, fileName)) return body;

	const linkLine = `- [[${fileName}|${label}]]`;
	const cleaned = body.replace(/^(?:\r?\n)+/, "");
	const lines = cleaned.split("\n");

	if (PLAYER_LINE_RE.test(lines[0]?.trim() ?? "")) {
		// 跳过播放器行之后已有的空行，链接紧跟播放器段落
		let index = 1;
		while (index < lines.length && lines[index].trim() === "") index++;
		const head = lines.slice(0, index).join("\n").trimEnd();
		const rest = lines.slice(index).join("\n");
		return rest ? `${head}\n\n${linkLine}\n\n${rest}` : `${head}\n\n${linkLine}\n\n`;
	}

	return cleaned ? `${linkLine}\n\n${cleaned}` : `${linkLine}\n`;
}

/**
 * 剥离正文开头的播放器行与逐字稿链接行（含空行），用于喂 LLM 前清理。
 * 只处理开头连续区块，正文中间的用户内容不动。
 */
export function stripLeadingPlayerAndLinks(body: string): string {
	let rest = body.replace(/^(?:\r?\n)+/, "");
	let changed = false;

	const playerBreak = rest.indexOf("\n");
	const playerLine = (playerBreak === -1 ? rest : rest.slice(0, playerBreak)).trim();
	if (playerLine && PLAYER_LINE_RE.test(playerLine)) {
		rest = playerBreak === -1 ? "" : rest.slice(playerBreak + 1);
		changed = true;
	}
	rest = rest.replace(/^(?:\r?\n)+/, "");

	while (rest.length > 0) {
		const linkBreak = rest.indexOf("\n");
		const line = (linkBreak === -1 ? rest : rest.slice(0, linkBreak)).trim();
		if (!isTranscriptLinkLine(line)) break;
		rest = linkBreak === -1 ? "" : rest.slice(linkBreak + 1);
		rest = rest.replace(/^(?:\r?\n)+/, "");
		changed = true;
	}

	return changed ? rest : body;
}

/** 取正文开头已有的逐字稿链接行；没有返回空字符串（写入时保留用） */
export function resolveTranscriptLinkLine(body: string): string {
	const lines = body.replace(/^(?:\r?\n)+/, "").split("\n");
	let index = 0;
	if (PLAYER_LINE_RE.test(lines[0]?.trim() ?? "")) index = 1;
	while (index < lines.length && lines[index].trim() === "") index++;
	const line = lines[index]?.trim() ?? "";
	return isTranscriptLinkLine(line) ? line : "";
}

/**
 * 从落盘的逐字稿 md 回填 session.transcript：
 * 去掉开头的 `# 标题` 与首尾空白，保留发言人分段正文。
 */
export function extractTranscriptText(markdown: string): string {
	const lines = String(markdown ?? "").replace(/\r\n?/g, "\n").split("\n");
	let start = 0;
	while (start < lines.length && lines[start].trim() === "") start++;
	if (start < lines.length && /^#{1,6}\s/.test(lines[start].trim())) start++;
	return lines.slice(start).join("\n").trim();
}
