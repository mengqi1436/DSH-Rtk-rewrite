window.__ModuleLoader__.load({
	id: "dsh-pwsh-rtk-rewrite",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		const React = require("react");

		/* ============================================================
		 * rtk 节省读数 —— 挂在官方 `conversation.composer.dock` 席位
		 * （对话框卡片下方、与宿主自己的会话统计同一行）。
		 *
		 * 席位契约（@deepseek-ai/dsh-client-ui-conversation 0.2.2-rc.5，
		 * src/client/contract/slots.ts:315）：`{ kind: 'list'; scope: 'session' }`，
		 * 渲染点在 InputBar.tsx:596-601 —— 正是宿主自己渲染 ContextMeter 的那一格。
		 * list 席位可多条，`id` 是条目键，`order` 升序排；session 作用域意味着
		 * registration 的 `inject(sessionId)` 拿到当前会话 id，用它问后端「这个
		 * 会话的项目省了多少」。
		 *
		 * 数据来自同源路由 `/rtk-stats/api/summary`（lib/http.js），一份响应里有
		 * 三组数字，口径不同、**不许混算**：
		 *   - total / project：rtk 自己的 history.db（跨会话，带节省 token）；
		 *   - session：本进程内存台账（lib/session-stats.js），只有次数、没有 token，
		 *     再分 `rewritten`（走 ctx.shell 且被 rtk 改写）与 `bypassed`
		 *     （ops_bash 之类绕过 ctx.shell、从未被改写）。分开显示才能如实说明
		 *     「为什么改写数是 0」，而不是把没改写的命令算成改写。
		 * 任何失败都只让读数消失，绝不影响输入框。
		 * ============================================================ */

		const API = "/rtk-stats/api";
		const POLL_MS = 5000;
		const STYLE_ID = "dsh-pwsh-rtk-rewrite-stats-style";

		const zh = {
			label: "rtk 节省",
			commands: "次命令",
			saved: "省下",
			project: "本项目",
			all: "全局",
			unavailable: "rtk 统计不可用",
			noData: "本会话尚未走 rtk",
			session: "本次",
			sessionUnit: "次",
			rewritten: "改写",
			bypassed: "未改写",
			unattributed: "条未归因",
			subagents: "个子代理会话",
			sessionNoToken: "本次会话只计次数：节省量来自 rtk history.db，属项目/全局口径",
		};
		const en = {
			label: "rtk saved",
			commands: "cmds",
			saved: "saved",
			project: "project",
			all: "all",
			unavailable: "rtk stats unavailable",
			noData: "no rtk commands yet",
			session: "session",
			sessionUnit: "cmds",
			rewritten: "rewritten",
			bypassed: "not rewritten",
			unattributed: "unattributed",
			subagents: "subagent sessions",
			sessionNoToken: "session counts commands only; savings come from rtk history.db (project/all scope)",
		};

		let current = zh;

		/** 中文优先：宿主 UI 是中文，读数跟它一致即可。 */
		function attachLocale(locale) {
			if (!locale || typeof locale.register !== "function") return () => {};
			try {
				const offZh = locale.register("rtkRewrite", "zh", zh);
				const offEn = locale.register("rtkRewrite", "en", en);
				return () => {
					try { offZh(); } catch (e) {}
					try { offEn(); } catch (e) {}
				};
			} catch (e) {
				return () => {};
			}
		}

		/** 一次注入，重复调用无副作用（宿主热重载会再跑一次 apply）。 */
		function ensureStyles() {
			if (typeof document === "undefined" || document.getElementById(STYLE_ID)) return;
			const styleEl = document.createElement("style");
			styleEl.id = STYLE_ID;
			styleEl.textContent = [
				".rtk-stats{display:flex;align-items:center;gap:10px;padding:0 2px;",
				"font-size:11px;line-height:1.6;color:inherit;opacity:.72;",
				"font-variant-numeric:tabular-nums;user-select:none;white-space:nowrap;}",
				".rtk-stats__sep{opacity:.45;}",
				".rtk-stats__num{font-weight:600;}",
				".rtk-stats__dim{opacity:.75;}",
				".rtk-stats__warn{opacity:.55;font-style:italic;}",
			].join("");
			document.head.appendChild(styleEl);
		}

		/** 1200 → 1.2K，与 rtk gain 的写法一致。 */
		function compact(n) {
			const v = Number(n) || 0;
			if (v < 1000) return String(v);
			if (v < 1000000) return (v / 1000).toFixed(1).replace(/\.0$/, "") + "K";
			return (v / 1000000).toFixed(1).replace(/\.0$/, "") + "M";
		}

		/**
		 * 对话框下方的读数。
		 *
		 * 显示条件：历史数字（total/project）或本次会话数字至少一边有值；两边都空
		 * 才渲染 null —— 一个「暂无」的空行会把宿主的会话统计往下顶，比不显示更糟。
		 *
		 * 本次会话为 0 也要能看见「为什么是 0」：当前 profile 下唯一可用的 shell
		 * 工具 ops_bash 绕过 ctx.shell，改写数恒为 0，但 `bypassed` 会显示实际执行
		 * 过多少条 —— 「本次 12 次（改写 0 · 未改写 12）」比一个干瘪的 0 有用得多。
		 */
		function RtkStats(props) {
			const sessionId = props && props.sessionId;
			const [state, setState] = React.useState(null);

			React.useEffect(() => {
				let alive = true;
				let timer = null;

				const load = async () => {
					try {
						const query = sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : "";
						const res = await fetch(`${API}/summary${query}`, {
							headers: { accept: "application/json" },
							credentials: "same-origin",
						});
						if (!alive) return;
						if (!res.ok) {
							setState({ ok: false });
							return;
						}
						const body = await res.json();
						if (alive) setState(body);
					} catch (e) {
						if (alive) setState({ ok: false });
					}
				};

				load();
				timer = setInterval(load, POLL_MS);
				return () => {
					alive = false;
					if (timer !== null) clearInterval(timer);
				};
			}, [sessionId]);

			if (!state) return null;

			// ── 本次会话（内存台账，只有次数） ──
			const session = state.session && typeof state.session === "object" ? state.session : null;
			const sessionCommands = session ? Number(session.commands) || 0 : 0;
			const rewritten = session ? Number(session.rewritten) || 0 : 0;
			const bypassed = session ? Number(session.bypassed) || 0 : 0;
			// 未归因是**全局**口径（进程内所有上溯失败的具名桶），由 summary 顶层给出：
			// 单会话的 `session.unattributed` 恒为 0（D1 修复后的契约），读它等于永远看不见。
			const unattributed = Number(state.unattributed) || 0;
			const subagents = session ? Number(session.subagents) || 0 : 0;
			const entries = session && Array.isArray(session.entries) ? session.entries : [];

			// ── 历史（rtk history.db，跨会话，带 token） ──
			const scope = state.ok === true && state.project && state.project.commands > 0 ? state.project : null;
			const numbers = state.ok === true ? scope || state.total : null;
			const hasHistory = !!numbers && numbers.commands > 0;

			// 两边都没值才消失：history.db 读不到、本次会话也还没记录。
			if (!hasHistory && sessionCommands === 0 && unattributed === 0) return null;

			const parts = [];

			// 本次会话：本次 N 次（改写 X · 未改写 Y）。改写与未改写是两种不同的
			// 东西，分开写；它与右边 history.db 的 token 数字用分隔符隔开，口径不混。
			if (sessionCommands > 0) {
				parts.push(React.createElement("span", { key: "sess" }, [
					React.createElement("span", { key: "l", className: "rtk-stats__dim" }, current.session + " "),
					React.createElement("span", { key: "n", className: "rtk-stats__num" }, String(sessionCommands)),
					" " + current.sessionUnit,
					React.createElement(
						"span",
						{ key: "d", className: "rtk-stats__dim" },
						` (${current.rewritten} ${rewritten} · ${current.bypassed} ${bypassed})`,
					),
				]));
			}

			// 只跟踪到未归因的条目：不显示「本次 0 次」那种假零，只报未归因数。
			// 这是全局数字（可能来自别的会话），所以文案写「未归因」而不是「本次未归因」。
			if (sessionCommands === 0 && unattributed > 0) {
				parts.push(React.createElement(
					"span",
					{ key: "unattributed", className: "rtk-stats__warn" },
					`${unattributed} ${current.unattributed}`,
				));
			}

			if (hasHistory) {
				if (parts.length > 0) {
					parts.push(React.createElement("span", { key: "sep", className: "rtk-stats__sep" }, "·"));
				}
				parts.push(React.createElement("span", { key: "cmd" }, [
					React.createElement("span", { key: "n", className: "rtk-stats__num" }, String(numbers.commands)),
					" " + current.commands,
				]));
				parts.push(React.createElement("span", { key: "sep2", className: "rtk-stats__sep" }, "·"));
				parts.push(React.createElement("span", { key: "saved" }, [
					current.saved + " ",
					React.createElement("span", { key: "n", className: "rtk-stats__num" }, compact(numbers.saved)),
					" tokens",
					numbers.pct > 0
						? React.createElement("span", { key: "p", className: "rtk-stats__dim" }, ` (${numbers.pct}%)`)
						: null,
				]));
			}

			return React.createElement(
				"div",
				{
					className: "rtk-stats",
					title: hoverTitle({
						hasHistory, numbers, scope,
						sessionCommands, rewritten, bypassed, unattributed, subagents, entries,
					}),
				},
				React.createElement("span", { className: "rtk-stats__dim" }, "rtk"),
				...parts,
			);
		}

		/**
		 * 悬浮明细：本次会话逐条（最近 10 条，倒序）+ 口径说明。
		 *
		 * 口径必须写清三件事，否则数字一定被误读：本次只有次数没有 token；
		 * rewritten 与 bypassed 是两种不同的东西；未归因的条数不猜父会话。
		 */
		function hoverTitle(info) {
			const lines = [];
			if (info.sessionCommands > 0 || info.unattributed > 0) {
				if (info.sessionCommands > 0) {
					lines.push(
						`本次会话：${info.sessionCommands} 次命令（${current.rewritten} ${info.rewritten} · ${current.bypassed} ${info.bypassed}）`,
					);
				}
				if (info.subagents > 0) lines.push(`含 ${info.subagents} ${current.subagents}`);
				if (info.unattributed > 0) {
					lines.push(`${info.unattributed} ${current.unattributed}：会话已回收，无法并入本次对话，不计入次数`);
				}
				if (info.sessionCommands > 0) lines.push(current.sessionNoToken);
				for (const entry of info.entries.slice(-10).reverse()) {
					const mark = entry.kind === "rewritten" ? "✓" : "✗";
					const who = entry.subagent ? "子代理 " : "";
					const tool = entry.tool ? ` [${entry.tool}]` : "";
					const to = entry.kind === "rewritten" && entry.to ? ` → ${entry.to}` : "";
					lines.push(`${mark} ${who}${entry.from}${to}${tool}`);
				}
			}
			if (info.hasHistory) {
				lines.push(
					info.scope
						? `rtk history.db：${info.numbers.commands} 次命令，节省 ${info.numbers.saved} tokens（本项目）`
						: `rtk history.db：${info.numbers.commands} 次命令，节省 ${info.numbers.saved} tokens（全局）`,
				);
			}
			return lines.join("\n");
		}

		// slots 是宿主 client 服务（ui-renderer 提供），不是可 require 的包。
		const inject = ["slots", "locale"];

		function apply(ctx) {
			ensureStyles();
			if (ctx.locale) {
				ctx.effect(() => attachLocale(ctx.locale), "dsh-pwsh-rtk-rewrite: dictionaries");
			}
			if (!ctx.slots) {
				console.warn("[rtk-rewrite] 宿主未提供 slots 服务，统计读数不会挂载");
				return;
			}
			// 席位可能不存在（内核早于 0.2.2-rc.x 时没有这个 dock）：软失败，
			// 一条 try/catch 兜住，绝不让 apply 抛出去连累 shell executor。
			try {
				ctx.effect(
					() =>
						ctx.slots.inject("conversation.composer.dock", () =>
							ctx.slots.register(
								{
									name: "conversation.composer.dock",
									id: "rtk-stats",
									order: 5,
									inject: (sessionId) => ({ sessionId }),
								},
								RtkStats,
							),
						),
					"dsh-pwsh-rtk-rewrite: stats dock",
				);
			} catch (error) {
				console.warn("[rtk-rewrite] composer dock 席位不可用，统计读数跳过：", error);
			}
		}

		exports.apply = apply;
		exports.inject = inject;
		return module.exports;
	},
});
