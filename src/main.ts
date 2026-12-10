import { Notice, Plugin, TFile } from "obsidian";
import type { WorkspaceLeaf } from "obsidian";
import { MeetingPanel, VIEW_TYPE, type PanelHost } from "./panel/MeetingPanel";
import { VerbatimSettingTab, type SettingsHost } from "./settings";
import { MeetingRecorder } from "./record/Recorder";
import { createXunfeiProvider } from "./providers/xunfei";
import { createTingjiClient } from "./providers/tingji";
import { createLlmClient } from "./llm/client";
import { organize as organizeTranscript } from "./llm/organize";
import { PROMPT_SPECS, findSpecByBasename } from "./llm/prompts";
import { createEmptySession, loadPersistedData, mergeSettings } from "./session";
import {
	appendMeetingLink,
	ensureFolder,
	insertPlayerAtBodyTop,
	splitFrontmatter,
	uniquePath,
} from "./util/vault";
import {
	buildSessionFileNamePlan,
	buildTranscriptBaseName,
	findLatestSessionFilePair,
	isOwnedAudioPath,
} from "./util/audio-naming";
import { isImportBusy, isTingjiSessionInFolder } from "./util/session-guard";
import {
	extractTranscriptText,
	insertTranscriptLinkBelowPlayer,
	PLAYER_LINE_RE,
	resolveTranscriptLinkLine,
	stripLeadingPlayerAndLinks,
} from "./util/note-body";
import { buildAudioBaseName } from "./util/format";
import { sha256Hex } from "./util/crypto";
import { AudioProcessStatus, renderTranscriptMarkdown, TingjiError } from "./tingji";
import type { TingjiListItem } from "./tingji";
import { ATTACHMENT_DIR, MEETING_FOLDER_RE } from "./types";
import type { Binding, Recorder, Session, VerbatimSettings } from "./types";

/**
 * XDF Verbatim 主流程：绑定页面 → 录音落盘 → 讯飞转写 → LLM 整理 → 写回笔记。
 * 面板（MeetingPanel）通过 PanelHost 调用这里的公开方法；绑定关系只存内存。
 */
export default class VerbatimPlugin extends Plugin implements PanelHost, SettingsHost {
	settings: VerbatimSettings = mergeSettings(null);
	session: Session | null = null;
	/** 仅内存，重启即失效 */
	binding: Binding | null = null;
	recorder: Recorder | null = null;
	/** 最近一次转写进度文案，供面板展示 */
	progress = "";

	private listeners = new Set<() => void>();

	async onload(): Promise<void> {
		const raw = await this.loadData();
		const data = loadPersistedData(raw);
		this.settings = data.settings;
		this.session = data.session;

		this.registerView(VIEW_TYPE, (leaf) => new MeetingPanel(leaf, this));

		this.addRibbonIcon("mic", "Verbatim 会议录音", () => {
			void this.openPanel();
		});

		this.addCommand({
			id: "open-panel",
			name: "打开录音面板",
			callback: () => {
				void this.openPanel();
			},
		});

		this.addCommand({
			id: "bind-current-page",
			name: "绑定当前页面",
			callback: () => {
				void this.bindActiveFile();
			},
		});

		this.addSettingTab(new VerbatimSettingTab(this.app, this));
	}

	onunload(): void {
		this.recorder?.abort();
		this.recorder = null;
		this.app.workspace.detachLeavesOfType(VIEW_TYPE);
	}

	async saveSettings(): Promise<void> {
		await this.saveData({ settings: this.settings, session: this.session });
	}

	/** 绑定关系不持久化，因此与 saveSettings 写同样的负载 */
	async saveSession(): Promise<void> {
		await this.persistSession();
		await this.syncLocalTranscript();
	}

	/** 只写 data.json；内部状态切换用，避免无关的转写稿落盘 */
	private persistSession(): Promise<void> {
		return this.saveData({ settings: this.settings, session: this.session });
	}

	/**
	 * 本地录音转写稿落盘：`yyyy-MM-dd {displayName} 逐字稿.md`（与听记同一命名/公共函数）。
	 * 转写完成与面板防抖保存都会走到；内容未变不写盘。
	 * 听记来源的 md 由导入时渲染，不在此覆盖。
	 */
	private async syncLocalTranscript(): Promise<void> {
		try {
			const session = this.session;
			if (!session || session.source !== "local") return;

			const transcript = session.transcript;
			if (!transcript.trim()) return;

			const audioName = lastPathSegment(session.audioPath);
			const audioStem = audioName.replace(/\.[^.]+$/, "");
			if (!audioStem) return;

			const slash = session.audioPath.lastIndexOf("/");
			const dir = slash === -1 ? "" : session.audioPath.slice(0, slash);
			const transcriptName = buildTranscriptBaseName(audioStem);
			const path = dir ? `${dir}/${transcriptName}.md` : `${transcriptName}.md`;
			const content = `${transcript.replace(/\s+$/, "")}\n`;

			const existing = this.app.vault.getAbstractFileByPath(path);
			if (existing instanceof TFile) {
				if ((await this.app.vault.read(existing)) !== content) {
					await this.app.vault.modify(existing, content);
				}
				return;
			}
			await this.app.vault.create(path, content);
		} catch (error) {
			// 落盘失败不阻断 data.json 保存与主流程
			console.error("XDF Verbatim: 落盘本地转写稿失败", error);
		}
	}

	/** 本地录音转写完成后，在绑定页面补逐字稿链接（幂等；未绑定跳过） */
	private async ensureLocalTranscriptLink(session: Session): Promise<void> {
		const binding = this.binding;
		if (!binding) return;
		try {
			const audioStem = lastPathSegment(session.audioPath).replace(/\.[^.]+$/, "");
			if (!audioStem) return;
			await this.insertTranscriptLink(binding, `${buildTranscriptBaseName(audioStem)}.md`);
		} catch (error) {
			console.error("XDF Verbatim: 插入逐字稿链接失败", error);
		}
	}

	/** 面板订阅状态变化；返回取消函数 */
	subscribe(callback: () => void): () => void {
		this.listeners.add(callback);
		return () => {
			this.listeners.delete(callback);
		};
	}

	notify(): void {
		for (const callback of Array.from(this.listeners)) {
			try {
				callback();
			} catch (error) {
				console.error("XDF Verbatim: 面板订阅回调失败", error);
			}
		}
	}

	// ── 绑定 ───────────────────────────────────────────────

	/** 校验当前打开的笔记并建立绑定；失败时 Notice 并返回 null */
	async bindCurrentFile(docType: string): Promise<Binding | null> {
		const spec = PROMPT_SPECS[docType];
		if (!spec) {
			new Notice(`未知文档类型：${docType}`);
			return null;
		}

		const file = this.app.workspace.getActiveFile();
		if (!file) {
			new Notice("没有打开的笔记，请先打开会议记录或教研笔记。");
			return null;
		}

		if (file.extension !== "md" || !spec.matchBasenames.includes(file.basename)) {
			new Notice(`当前笔记不是${spec.displayName}，请打开例会内的${spec.matchBasenames.join(" / ")}.md。`);
			return null;
		}

		const parent = file.parent;
		const folderName = parent?.name ?? "";
		if (!parent || !MEETING_FOLDER_RE.test(folderName)) {
			new Notice("不在例会文件夹内，请先跑 base 的周例会记录。");
			return null;
		}

		const meetingFolder = parent.path;
		const binding: Binding = {
			targetFile: file,
			meetingFolder,
			attachmentDir: `${meetingFolder}/${ATTACHMENT_DIR}`,
			audioBaseName: buildAudioBaseName(new Date(), spec.displayName),
			docType: spec.docType,
		};

		this.binding = binding;
		this.notify();
		new Notice(`已绑定：${folderName}/${file.name}`);

		// 重启后绑定关系丢失：按命名约定找回本页已录的音频，重建会话
		const restored = await this.restoreSessionFromBinding(binding, spec.displayName);
		if (restored) {
			new Notice(`已找回录音：${restored}，可直接转写。`);
			this.notify();
		}

		return binding;
	}

	/** 命令入口：按当前文件名推断文档类型 */
	private async bindActiveFile(): Promise<void> {
		const file = this.app.workspace.getActiveFile();
		if (!file) {
			new Notice("没有打开的笔记，请先打开会议记录或教研笔记。");
			return;
		}
		const spec = findSpecByBasename(file.basename);
		if (!spec) {
			new Notice("当前笔记不是会议记录/教研笔记，无法绑定。");
			return;
		}
		await this.bindCurrentFile(spec.docType);
	}

	unbind(): void {
		this.recorder?.abort();
		this.recorder = null;
		this.binding = null;
		this.progress = "";
		this.notify();
	}

	/** 清零面板：解除绑定并丢弃当前会话；不删录音文件，不动笔记内容 */
	async clearPanel(): Promise<void> {
		const state = this.session?.state;
		const busy =
			state === "uploading" || state === "transcribing" || state === "organizing" || state === "writing";
		if (busy || this.recorder?.isActive()) {
			new Notice("任务进行中，无法清零。");
			return;
		}
		this.binding = null;
		this.session = null;
		this.progress = "";
		await this.saveSession();
		this.notify();
		new Notice("面板已清零，录音文件与笔记内容未受影响。");
	}

	// ── 录音 ───────────────────────────────────────────────

	async startRecording(): Promise<void> {
		if (!this.binding) {
			new Notice("请先绑定会议记录或教研笔记。");
			throw new Error("未绑定页面，无法开始录音。");
		}
		if (this.recorder?.isActive()) return;

		const recorder = new MeetingRecorder();
		this.recorder = recorder;
		try {
			await recorder.start();
			this.progress = "";
			this.notify();
		} catch (error) {
			// 面板依赖抛出判断是否进入录音态
			this.recorder = null;
			this.notify();
			new Notice(`启动录音失败：${messageOf(error)}`);
			throw error;
		}
	}

	pauseRecording(): void {
		this.recorder?.pause();
		this.notify();
	}

	resumeRecording(): void {
		this.recorder?.resume();
		this.notify();
	}

	/** 停止录音 → 落盘 attachment → 插播放器 → 首页追加链接 → 新建会话 */
	async stopRecording(): Promise<void> {
		const binding = this.binding;
		if (!binding) {
			new Notice("请先绑定会议记录或教研笔记。");
			return;
		}
		const recorder = this.recorder;
		if (!recorder) {
			new Notice("当前没有正在进行的录音。");
			return;
		}

		try {
			const blob = await recorder.stop();
			this.recorder = null;
			this.progress = "";
			this.notify();

			if (blob.size === 0) {
				new Notice("录音失败：没有采集到音频。");
				return;
			}

			const buffer = await blob.arrayBuffer();
			const hash = await sha256Hex(buffer);

			await ensureFolder(this.app, binding.attachmentDir);
			const path = await uniquePath(this.app, binding.attachmentDir, binding.audioBaseName, "webm");
			await this.app.vault.createBinary(path, buffer);

			const fileName = lastPathSegment(path);

			// 音频已落盘，先建会话：后续插引用失败也不影响用户继续转写这条录音
			this.session = createEmptySession(path, hash);
			await this.saveSession();

			// 插入引用失败只提示，不触发外层 fail（否则会把已保存的音频标记成 error 状态）
			try {
				await this.insertPlayer(binding, fileName);
				await this.appendHomeLink(binding, fileName);
			} catch (error) {
				console.error("XDF Verbatim: 插入录音引用失败", error);
				new Notice("录音已保存，但插入引用失败：" + messageOf(error));
			}

			this.notify();
			new Notice(`录音已保存：${fileName}`);
		} catch (error) {
			this.recorder = null;
			await this.fail("保存录音失败", error);
		}
	}

	// ── 转写 ───────────────────────────────────────────────

	async transcribe(): Promise<void> {
		const session = this.session;
		if (!session || !session.audioPath) {
			new Notice("没有可转写的录音。");
			return;
		}

		const audioFile = this.app.vault.getAbstractFileByPath(session.audioPath);
		if (!(audioFile instanceof TFile)) {
			await this.fail("转写失败", new Error(`音频文件不存在：${session.audioPath}`));
			return;
		}

		try {
			session.state = "uploading";
			session.error = null;
			this.progress = "准备上传…";
			await this.saveSession();
			this.notify();

			const provider = createXunfeiProvider(this.settings.xunfei);
			const audio = await this.app.vault.adapter.readBinary(session.audioPath);
			const result = await provider.transcribe({
				audio,
				fileName: audioFile.name,
				enableDiarization: true,
				onProgress: (label) => {
					this.progress = label;
					// 上传结束后 provider 的进度文案进入「转写 / 排队」阶段
					if (label.includes("转写")) session.state = "transcribing";
					this.notify();
				},
			});

			const lines = result.segments
				.map((segment) => `${segment.speaker ? `${segment.speaker}：` : ""}${segment.text}`)
				.filter((line) => line.trim().length > 0);
			session.transcript = lines.length > 0 ? lines.join("\n") : result.text;

			// provider 在 raw 里保留了 orderId / signatureRandom，落库便于后续排查
			const raw = result.raw && typeof result.raw === "object" ? (result.raw as Record<string, unknown>) : {};
			session.orderId = readOptionalString(raw.orderId) ?? session.orderId;
			session.signatureRandom = readOptionalString(raw.signatureRandom) ?? session.signatureRandom;

			session.state = "transcribed";
			session.error = null;
			await this.saveSession();
			await this.ensureLocalTranscriptLink(session);
			this.notify();
			new Notice("转写完成。");
		} catch (error) {
			await this.fail("转写失败", error);
		}
	}

	// ── 听记导入（东方听记） ───────────────────────────────

	/** 拉取最近 7 天听记列表（dataScope=mine） */
	async fetchTingjiList(): Promise<TingjiListItem[]> {
		try {
			const client = createTingjiClient(this.settings.tingji);
			const result = await client.list();
			return result.records;
		} catch (error) {
			new Notice(`获取听记列表失败：${messageOf(error)}`);
			throw error;
		}
	}

	/**
	 * 导入一条听记：确认转写完成 → 拉转写稿与音频 → 落盘 attachment/ →
	 * 新建 tingji 会话 → 正文播放器 + 首页音频/转写稿两条链接。
	 */
	async selectTingji(fileId: string): Promise<void> {
		// 忙碌守卫：录音或转写 / 整理 / 写入进行中不得覆盖当前会话
		if (isImportBusy(this.session?.state, this.recorder?.isActive() ?? false)) {
			new Notice("录音或转写/整理进行中，无法导入听记。");
			return;
		}

		const binding = this.binding;
		if (!binding) {
			new Notice("请先绑定会议记录或教研笔记。");
			return;
		}

		const client = createTingjiClient(this.settings.tingji);
		try {
			this.progress = "查询听记状态…";
			this.notify();

			let detail = await client.detail(fileId);
			if (detail.audioProcessStatus === AudioProcessStatus.Failed) {
				throw new TingjiError("听记转写失败，请检查听记 App 内的录音。", "TRANSCRIBE_FAILED");
			}
			if (detail.audioProcessStatus !== AudioProcessStatus.Success) {
				detail = await client.pollUntilReady(fileId, (label) => {
					this.progress = label;
					this.notify();
				});
			}

			this.progress = "获取转写稿…";
			this.notify();
			const transcript = await client.getTranscript(fileId);

			this.progress = "获取音频下载地址…";
			this.notify();
			const downloadInfo = await client.getAudioDownloadInfo(fileId);

			this.progress = "下载音频…";
			this.notify();
			const buffer = await client.downloadAudioBinary(downloadInfo.fileUrl);
			const hash = await sha256Hex(buffer);

			// 先落盘音频与两份转写稿，再建会话；中途失败不覆盖旧会话
			await ensureFolder(this.app, binding.attachmentDir);
			const displayName = PROMPT_SPECS[binding.docType]?.displayName ?? "";
			if (!displayName) throw new Error(`未知文档类型：${binding.docType}`);

			// 统一命名：与本地录音同约定，日期取导入当天（本地日期）；后缀取服务端实际值
			const plan = buildSessionFileNamePlan(
				new Date(),
				displayName,
				"tingji",
				extensionOf(downloadInfo.fileName),
			);
			const audioPath = await this.saveTingjiAudio(
				binding,
				plan.audioBaseName,
				plan.audioExtension,
				buffer,
			);
			const audioFileName = lastPathSegment(audioPath);

			// 逐字稿沿用音频基础名（含重名序号），保证重绑时能按同前缀配对
			const audioStem = audioFileName.replace(/\.[^.]+$/, "");
			const transcriptBase =
				audioStem === plan.audioBaseName && plan.transcriptBaseName
					? plan.transcriptBaseName
					: buildTranscriptBaseName(audioStem);
			const rawPath = await uniquePath(this.app, binding.attachmentDir, transcriptBase, "json");
			await this.app.vault.create(rawPath, JSON.stringify(transcript.raw, null, 2));
			const mdPath = await uniquePath(this.app, binding.attachmentDir, transcriptBase, "md");
			await this.app.vault.create(mdPath, renderTranscriptMarkdown(detail.title, transcript.segments));
			const mdFileName = lastPathSegment(mdPath);

			this.session = createEmptySession(audioPath, hash, "tingji", fileId);
			this.session.transcript = transcript.text;
			this.session.state = "transcribed";
			await this.saveSession();

			this.progress = "";
			this.notify();

			try {
				await this.insertPlayer(binding, audioFileName);
				await this.insertTranscriptLink(binding, mdFileName);
				await this.appendHomeLink(binding, audioFileName, "🎧 会议录音");
				await this.appendHomeLink(binding, mdFileName, "📝 转写稿");
			} catch (error) {
				console.error("XDF Verbatim: 插入听记引用失败", error);
				new Notice("听记已导入，但插入引用失败：" + messageOf(error));
			}

			new Notice(`已导入听记：${audioFileName}`);
		} catch (error) {
			this.progress = "";
			this.notify();
			new Notice(`导入听记失败：${messageOf(error)}`);
			throw error;
		}
	}

	/** 按统一命名落盘听记音频（重名自动加序号；后缀由命名计划给出） */
	private async saveTingjiAudio(
		binding: Binding,
		baseName: string,
		extension: string,
		buffer: ArrayBuffer,
	): Promise<string> {
		const path = await uniquePath(this.app, binding.attachmentDir, baseName, extension || "mp3");
		await this.app.vault.createBinary(path, buffer);
		return path;
	}

	// ── 整理 ───────────────────────────────────────────────

	async organize(): Promise<void> {
		const session = this.session;
		if (!session || !session.transcript.trim()) {
			new Notice("没有可整理的转写稿。");
			return;
		}
		const binding = this.binding;
		if (!binding) {
			new Notice("请先绑定会议记录或教研笔记。");
			return;
		}
		const spec = PROMPT_SPECS[binding.docType];
		if (!spec) {
			await this.fail("整理失败", new Error(`绑定了未知文档类型：${binding.docType}`));
			return;
		}
		const target = this.app.vault.getAbstractFileByPath(binding.targetFile.path);
		if (!(target instanceof TFile)) {
			await this.fail("整理失败", new Error(`绑定页面不存在：${binding.targetFile.path}`));
			return;
		}

		try {
			session.state = "organizing";
			session.error = null;
			this.progress = "整理中…";
			await this.saveSession();
			this.notify();

			const content = await this.app.vault.read(target);
			const { body } = splitFrontmatter(content);
			// 剥离播放器与逐字稿链接行，不要喂给 LLM
			const bodyCleaned = stripLeadingPlayerAndLinks(body);
			const client = createLlmClient(this.settings.llm);
			const result = await organizeTranscript(client, spec, session.transcript, bodyCleaned);
			session.draft = result.draft;

			session.state = "organized";
			session.error = null;
			await this.saveSession();
			this.notify();
			new Notice(
				result.truncated
					? "整理完成，但模型输出疑似被截断，请检查成稿是否完整。"
					: "整理完成，请确认后写入。",
			);
		} catch (error) {
			await this.fail("整理失败", error);
		}
	}

	// ── 写入 ───────────────────────────────────────────────

	async writeToNote(): Promise<void> {
		const session = this.session;
		const draft = session?.draft.trim() ?? "";
		if (!session || !draft) {
			new Notice("没有可写入的整理稿。");
			return;
		}
		const binding = this.binding;
		if (!binding) {
			new Notice("请先绑定会议记录或教研笔记。");
			return;
		}
		const target = this.app.vault.getAbstractFileByPath(binding.targetFile.path);
		if (!(target instanceof TFile)) {
			await this.fail("写入失败", new Error(`绑定页面不存在：${binding.targetFile.path}`));
			return;
		}

		try {
			session.state = "writing";
			session.error = null;
			this.progress = "写入中…";
			this.notify();

			const content = await this.app.vault.read(target);
			const { frontmatter, body } = splitFrontmatter(content);

			// 保留正文顶部已有的播放器与逐字稿链接；缺失时按当前音频路径重建播放器
			const playerLine = resolvePlayerLine(body, session);
			const transcriptLinkLine = resolveTranscriptLinkLine(body);
			const preamble = [playerLine, transcriptLinkLine].filter(Boolean).join("\n\n");

			// 防御性兜底：如果 draft 首行已经是播放器，不要再插第二次
			const draftAlreadyHasPlayer = PLAYER_LINE_RE.test(draft.replace(/^(?:\r?\n)+/, "").split("\n", 1)[0].trim());
			const newBody = preamble && !draftAlreadyHasPlayer
				? `${preamble}\n\n${draft}\n`
				: `${draft}\n`;
			await this.app.vault.modify(target, `${frontmatter}${newBody}`);

			session.state = "done";
			session.error = null;
			await this.saveSession();
			this.notify();
			new Notice("已写入。");
		} catch (error) {
			await this.fail("写入失败", error);
		}
	}

	// ── 内部工具 ───────────────────────────────────────────

	/**
	 * 绑定页面后，两源统一找回该页最新的「音频+逐字稿」对并重建会话；返回文件名或 null。
	 * 目录不存在 / 无匹配候选 / 已有同目录会话时返回 null，不影响绑定主流程。
	 * 逐字稿缺失时降级为仅找回音频（兼容历史无落盘文件的旧数据）。
	 */
	private async restoreSessionFromBinding(binding: Binding, displayName: string): Promise<string | null> {
		try {
			const folder = this.app.vault.getFolderByPath(binding.attachmentDir);
			if (!folder) return null;

			// 保护 tingji 会话：只要仍在本次例会 attachment 内，就不得用其他候选重建
			// 空会话覆盖转写稿 / 整理稿。
			if (isTingjiSessionInFolder(this.session, binding.attachmentDir)) {
				return null;
			}

			// 保护已有会话：直接按 session 路径判断目录与类型，不依赖候选列表命中，
			// 避免磁盘候选变化（如重名文件被删）时冲掉转写稿 / 整理稿。
			if (this.session && isOwnedAudioPath(this.session.audioPath, binding.attachmentDir, displayName)) {
				return null;
			}

			const files = folder.children.filter((child): child is TFile => child instanceof TFile);

			// 两源同一参数化函数：输入目录文件 + 页面名 + 可接受音频后缀集合
			const candidate = findLatestSessionFilePair(
				files.map((file) => ({
					basename: file.basename,
					extension: file.extension,
					mtime: file.stat.mtime,
				})),
				displayName,
				["webm", "mp3"],
				{ allowTranscriptOnly: true },
			);
			if (!candidate) return null;

			// 音频缺失时仅回稿：audioExtension 为空，按同前缀 mp3 记路径（面板可直接整理）
			const hasAudio = candidate.audioExtension !== "";
			const audioPath = hasAudio
				? `${binding.attachmentDir}/${candidate.audioBaseName}.${candidate.audioExtension}`
				: `${binding.attachmentDir}/${candidate.audioBaseName}.mp3`;
			let hash = "";
			if (hasAudio) {
				const audioFile = this.app.vault.getAbstractFileByPath(audioPath);
				if (!(audioFile instanceof TFile)) return null;
				hash = await sha256Hex(await this.app.vault.readBinary(audioFile));
			}

			let transcript = "";
			if (candidate.transcriptBaseName) {
				const mdFile = this.app.vault.getAbstractFileByPath(
					`${binding.attachmentDir}/${candidate.transcriptBaseName}.md`,
				);
				if (mdFile instanceof TFile) {
					transcript = extractTranscriptText(await this.app.vault.read(mdFile));
				}
			}
			if (!hasAudio && !transcript) return null;

			// 仅回稿按听记处理，避免再次触发本地稿同步覆盖已有 md
			const source = !hasAudio || candidate.audioExtension === "mp3" ? "tingji" : "local";
			this.session = createEmptySession(audioPath, hash, source, null);
			if (transcript) {
				this.session.transcript = transcript;
				this.session.state = "transcribed";
			}
			await this.persistSession();

			// 有逐字稿时幂等补齐正文播放器与链接；旧数据无稿保持原行为
			if (transcript && candidate.transcriptBaseName) {
				try {
					if (hasAudio) await this.insertPlayer(binding, lastPathSegment(audioPath));
					await this.insertTranscriptLink(binding, `${candidate.transcriptBaseName}.md`);
				} catch (error) {
					console.error("XDF Verbatim: 补齐转写稿引用失败", error);
				}
			}

			return hasAudio ? lastPathSegment(audioPath) : `${candidate.transcriptBaseName}.md`;
		} catch (error) {
			console.error("XDF Verbatim: 找回已录音频失败", error);
			return null;
		}
	}

	private async openPanel(): Promise<void> {
		const { workspace } = this.app;
		let leaf: WorkspaceLeaf | null = workspace.getLeavesOfType(VIEW_TYPE)[0] ?? null;
		if (!leaf) {
			leaf = workspace.getRightLeaf(false);
			if (!leaf) {
				new Notice("无法打开录音面板。");
				return;
			}
			await leaf.setViewState({ type: VIEW_TYPE, active: true });
		}
		await workspace.revealLeaf(leaf);
	}

	/** 把播放器插入绑定页面正文最顶部（frontmatter 原样保留） */
	private async insertPlayer(binding: Binding, fileName: string): Promise<void> {
		const target = this.app.vault.getAbstractFileByPath(binding.targetFile.path);
		if (!(target instanceof TFile)) {
			throw new Error(`绑定页面不存在：${binding.targetFile.path}`);
		}
		const content = await this.app.vault.read(target);
		const { frontmatter, body } = splitFrontmatter(content);
		const updatedBody = insertPlayerAtBodyTop(body, fileName);
		// 已存在同一播放器时不重复写盘
		if (updatedBody === body) return;
		await this.app.vault.modify(target, `${frontmatter}${updatedBody}`);
	}

	/** 在绑定页面播放器下方写入指向本页逐字稿的链接（已存在则跳过） */
	private async insertTranscriptLink(binding: Binding, fileName: string): Promise<void> {
		const target = this.app.vault.getAbstractFileByPath(binding.targetFile.path);
		if (!(target instanceof TFile)) {
			throw new Error(`绑定页面不存在：${binding.targetFile.path}`);
		}
		const content = await this.app.vault.read(target);
		const { frontmatter, body } = splitFrontmatter(content);
		const updatedBody = insertTranscriptLinkBelowPlayer(body, fileName);
		if (updatedBody === body) return;
		await this.app.vault.modify(target, `${frontmatter}${updatedBody}`);
	}

	/** 例会首页存在时，在「📂 本次会议文件」区块追加文件链接 */
	private async appendHomeLink(binding: Binding, fileName: string, label = "🎧 会议录音"): Promise<void> {
		const folderName = lastPathSegment(binding.meetingFolder);
		if (!folderName) return;
		const home = this.app.vault.getAbstractFileByPath(`${binding.meetingFolder}/${folderName}.md`);
		if (home instanceof TFile) await appendMeetingLink(this.app, home, fileName, label);
	}

	/** 统一失败处理：记 error 状态 + Notice；保存失败不掩盖原始错误 */
	private async fail(prefix: string, error: unknown): Promise<void> {
		const text = `${prefix}：${messageOf(error)}`;
		if (this.session) {
			this.session.state = "error";
			this.session.error = text;
			await this.saveSession();
		}
		this.notify();
		new Notice(text);
	}
}

/** body 第一行若已是音频内嵌播放器则原样保留，否则按音频路径重新生成 */
function resolvePlayerLine(body: string, session: Session): string {
	const firstLine = body.replace(/^(?:\r?\n)+/, "").split("\n", 1)[0].trim();
	if (PLAYER_LINE_RE.test(firstLine)) return firstLine;

	const fileName = lastPathSegment(session.audioPath);
	return fileName ? `![[${fileName}]]` : "";
}

function extensionOf(fileName: string): string | undefined {
	const match = /\.([A-Za-z0-9]+)$/.exec(fileName ?? "");
	return match ? match[1] : undefined;
}

function lastPathSegment(path: string): string {
	const segments = path.split("/").filter((segment) => segment.length > 0);
	return segments.length > 0 ? segments[segments.length - 1] : "";
}

function readOptionalString(value: unknown): string | null {
	return typeof value === "string" && value.length > 0 ? value : null;
}

function messageOf(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
