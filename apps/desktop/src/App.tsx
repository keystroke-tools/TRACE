import { useEffect, useRef, useState } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { openUrl } from "@tauri-apps/plugin-opener";
import {
	telemetryDataSource,
	type DiscordReviewActivity,
	type LiveBroadcastOptions,
	type LiveBroadcastStatus,
	type LiveSettings,
	type RecordedSessionSummary,
	type SharedSessionImportProgress,
	type SharedSessionImportResult,
	type TelemetryStatus,
} from "./data-source";
import { Footer } from "./app/Footer";
import { Navigation, type Section } from "./app/Navigation";
import { ImportProgressOverlay } from "./components/ImportProgressOverlay";
import { consumeChangelog, markChangelogSeen } from "./features/changelog/changelog";
import { WhatsNewDialog } from "./features/changelog/WhatsNewDialog";
import { ComparePage } from "./features/compare/ComparePage";
import type { ComparisonSelection } from "./features/compare/comparison-selection";
import { LivePage } from "./features/live/LivePage";
import { OverlaysPage } from "./features/overlays/OverlaysPage";
import { LapVisualizer } from "./features/sessions/LapVisualizer";
import { SessionDetail } from "./features/sessions/SessionDetail";
import { SessionsPage } from "./features/sessions/SessionsPage";
import { SessionSummaryModal } from "./features/sessions/SessionSummaryModal";
import { SettingsPage } from "./features/settings/SettingsPage";
import { SetupsPage } from "./features/setups/SetupsPage";
import { StatsPage } from "./features/stats/StatsPage";
import { autoIndexSetupsEnabled, indexDetectedSetupLibraries } from "./features/setups/setup-preferences";
import { useUpdater } from "./features/update/UpdateContext";
import { TitleBar } from "./TitleBar";
import { useToast } from "./Toast";

function updateDiscordReviewActivity(activity: DiscordReviewActivity | null) {
	void telemetryDataSource.setDiscordReviewActivity(activity).catch(() => {
		// Discord may be closed or unavailable; review navigation must remain unaffected.
	});
}

export function App() {
	const showToast = useToast();
	const updater = useUpdater();
	const [status, setStatus] = useState<TelemetryStatus | null>(null);
	const [liveBroadcast, setLiveBroadcast] = useState<LiveBroadcastStatus | null>(null);
	const [liveSettings, setLiveSettings] = useState<LiveSettings | null>(null);
	const liveMode = liveSettings?.autoStream.mode ?? "hosted";
	const [sessions, setSessions] = useState<RecordedSessionSummary[]>([]);
	const [section, setSection] = useState<Section>("LIVE");
	const [openSessionId, setOpenSessionId] = useState<string | null>(null);
	const [openLapIndex, setOpenLapIndex] = useState<number | null>(null);
	const [summarySessionId, setSummarySessionId] = useState<string | null>(null);
	const [summaryIsCompletion, setSummaryIsCompletion] = useState(false);
	const [comparisonSelection, setComparisonSelection] = useState<ComparisonSelection | null>(null);
	const [sharedImportProgress, setSharedImportProgress] = useState<SharedSessionImportProgress | null>(null);
	const [starting, setStarting] = useState(true);
	const [whatsNewOpen, setWhatsNewOpen] = useState(() => consumeChangelog(updater.currentVersion));
	const announcedAutomaticSession = useRef<string | null>(null);
	const announcedAutomaticError = useRef<string | null>(null);
	const handledCompletedSession = useRef<string | null>(null);
	const handledSharedImport = useRef<string | null>(null);
	const startupSetupIndexStarted = useRef(false);
	const openSession = sessions.find((session) => session.id === openSessionId) ?? null;
	const summarySession = sessions.find((session) => session.id === summarySessionId) ?? null;

	useEffect(() => {
		if (consumeChangelog(updater.currentVersion)) setWhatsNewOpen(true);
	}, [updater.currentVersion]);

	function closeWhatsNew() {
		markChangelogSeen(updater.currentVersion);
		setWhatsNewOpen(false);
	}

	useEffect(() => {
		if (!isTauri()) return undefined;
		let disposed = false;
		let unlistenResult: (() => void) | undefined;
		let unlistenProgress: (() => void) | undefined;
		const handleImport = (result: SharedSessionImportResult) => {
			const key = `${result.success}:${result.sessionId ?? ""}:${result.message}`;
			if (disposed || handledSharedImport.current === key) return;
			handledSharedImport.current = key;
			setSharedImportProgress(null);
			if (!result.success || !result.sessionId) {
				showToast({ kind: "error", title: "Could not import shared session", message: result.message, timeoutMs: 9_000 });
				return;
			}
			void telemetryDataSource.getSessions().then((nextSessions) => {
				setSessions(nextSessions);
				setSection("SESSIONS");
				setOpenSessionId(result.sessionId ?? null);
				setOpenLapIndex(null);
				showToast({
					kind: "success",
					title: "Shared session imported",
					message: `${result.lapCount ?? 0} ${result.lapCount === 1 ? "lap" : "laps"} added to your library.`,
					timeoutMs: 6_000,
				});
			});
		};
		void listen<SharedSessionImportResult>("shared-session-imported", (event) => handleImport(event.payload)).then((stop) => {
			if (disposed) {
				stop();
				return;
			}
			unlistenResult = stop;
			void telemetryDataSource.takeSharedSessionImportResult().then((result) => {
				if (result) handleImport(result);
			});
		});
		void listen<SharedSessionImportProgress>("shared-session-import-progress", (event) => setSharedImportProgress(event.payload)).then((stop) => {
			if (disposed) {
				stop();
				return;
			}
			unlistenProgress = stop;
			void telemetryDataSource.getSharedSessionImportProgress().then((progress) => {
				if (progress) setSharedImportProgress(progress);
			});
		});
		return () => {
			disposed = true;
			unlistenResult?.();
			unlistenProgress?.();
		};
	}, [showToast]);
	const selectLiveMode = async (mode: LiveBroadcastOptions["mode"]) => {
		if (!liveSettings || liveSettings.autoStream.mode === mode) return;
		try {
			setLiveSettings(
				await telemetryDataSource.setLiveSettings({
					...liveSettings,
					autoStream: { ...liveSettings.autoStream, mode },
				}),
			);
		} catch (error) {
			showToast({
				kind: "error",
				title: "Could not change Go Live destination",
				message: error instanceof Error ? error.message : String(error),
				timeoutMs: 8_000,
			});
		}
	};
	const liveOptions = (): LiveBroadcastOptions => {
		if (liveMode === "hosted") return { mode: "hosted" };
		return { mode: "local", localPort: liveSettings?.autoStream.localPort ?? undefined };
	};

	async function selectSimulator(simulatorId: string) {
		await telemetryDataSource.selectSimulator(simulatorId);
		setStatus(await telemetryDataSource.getStatus());
	}

	async function setReplayCaptureArmed(armed: boolean) {
		await telemetryDataSource.setReplayCaptureArmed(armed);
		setStatus(await telemetryDataSource.getStatus());
		showToast({
			kind: armed ? "success" : "info",
			title: armed ? "Next replay armed" : "Replay capture cancelled",
			message: armed ? "Load or restart the replay you want TRACE to save." : "TRACE will continue ignoring replay playback.",
			timeoutMs: 4_500,
		});
	}

	async function startRecordedBroadcast(sessionId: string, options: LiveBroadcastOptions) {
		try {
			const next = await telemetryDataSource.startRecordedLiveBroadcast(sessionId, options);
			setLiveBroadcast(next);
			showToast({
				kind: "success",
				title: "Preparing live replay",
				message:
					options.mode === "local"
						? "TRACE is starting a local spectator service and loading the recording."
						: "TRACE is loading the recording and connecting to the configured Go Live service.",
				timeoutMs: 4_500,
			});
		} catch (error) {
			showToast({ kind: "error", title: "Could not start Go Live", message: error instanceof Error ? error.message : String(error), timeoutMs: 9_000 });
		}
	}

	async function startActiveBroadcast(options: LiveBroadcastOptions) {
		try {
			setLiveBroadcast(await telemetryDataSource.startActiveLiveBroadcast(options));
			showToast({
				kind: "success",
				title: "Connecting active session",
				message: options.mode === "local" ? "TRACE is starting a local spectator screen." : "TRACE is publishing the current simulator session.",
				timeoutMs: 4_500,
			});
		} catch (error) {
			showToast({ kind: "error", title: "Could not start Go Live", message: error instanceof Error ? error.message : String(error), timeoutMs: 9_000 });
		}
	}

	async function stopLiveBroadcast() {
		try {
			setLiveBroadcast(await telemetryDataSource.stopLiveBroadcast());
			showToast({ kind: "success", title: "Ending live session", message: "TRACE is closing the publisher and spectator session.", timeoutMs: 4_000 });
		} catch (error) {
			showToast({ kind: "error", title: "Could not stop Go Live", message: error instanceof Error ? error.message : String(error), timeoutMs: 9_000 });
		}
	}

	async function copyLiveLink() {
		if (!liveBroadcast?.spectatorUrl) return;
		try {
			await navigator.clipboard.writeText(liveBroadcast.spectatorUrl);
			showToast({ kind: "success", title: "Live link copied", message: liveBroadcast.spectatorUrl, timeoutMs: 5_000 });
		} catch (error) {
			showToast({ kind: "error", title: "Could not copy live link", message: error instanceof Error ? error.message : String(error), timeoutMs: 7_000 });
		}
	}

	async function openLiveLink() {
		if (!liveBroadcast?.spectatorUrl) return;
		try {
			await openUrl(liveBroadcast.spectatorUrl);
		} catch (error) {
			showToast({ kind: "error", title: "Could not open live link", message: error instanceof Error ? error.message : String(error), timeoutMs: 7_000 });
		}
	}

	useEffect(() => {
		let disposed = false;
		let setupIndexTimer: number | undefined;
		void Promise.all([
			telemetryDataSource.getStatus(),
			telemetryDataSource.getSessions(),
			telemetryDataSource.getLiveBroadcastStatus(),
			telemetryDataSource.getLiveSettings(),
		])
			.then(([nextStatus, nextSessions, nextLiveBroadcast, nextLiveSettings]) => {
				if (disposed) return;
				setStatus(nextStatus);
				setSessions(nextSessions);
				setLiveBroadcast(nextLiveBroadcast);
				setLiveSettings(nextLiveSettings);
			})
			.catch((error) => {
				if (disposed) return;
				showToast({
					kind: "error",
					title: "Could not finish starting TRACE",
					message: error instanceof Error ? error.message : String(error),
					timeoutMs: 8_000,
				});
			})
			.finally(() => {
				if (disposed) return;
				setStarting(false);
				if (!autoIndexSetupsEnabled() || startupSetupIndexStarted.current) return;
				startupSetupIndexStarted.current = true;
				setupIndexTimer = window.setTimeout(() => {
					void indexDetectedSetupLibraries().catch(() => {
						// Setup discovery is maintenance work and must not interrupt startup.
					});
				}, 1_000);
			});
		return () => {
			disposed = true;
			if (setupIndexTimer !== undefined) window.clearTimeout(setupIndexTimer);
		};
	}, [showToast]);

	useEffect(() => {
		if (!isTauri()) return;
		void telemetryDataSource
			.getLibraryConnectionSettings()
			.then((settings) => {
				if (!settings.tokenConfigured || settings.pendingUploadCount === 0) return null;
				return telemetryDataSource.retryLibrarySyncQueue();
			})
			.then((result) => {
				if (!result) return;
				if (result.uploaded.length > 0) {
					const first = result.uploaded[0];
					showToast({
						kind: "success",
						title: "Private library upload resumed",
						message: `${result.uploaded.length} queued ${result.uploaded.length === 1 ? "session" : "sessions"} uploaded successfully.`,
						timeoutMs: 7_000,
						action: first
							? {
									label: "OPEN LIBRARY",
									onClick: () => {
										void openUrl(first.reviewUrl).catch((error) =>
											showToast({
												kind: "error",
												title: "Could not open private library",
												message: error instanceof Error ? error.message : String(error),
												timeoutMs: 8_000,
											}),
										);
									},
								}
							: undefined,
					});
				}
				if (result.pendingCount > 0) {
					showToast({
						kind: "error",
						title: "Private library uploads still waiting",
						message: `${result.pendingCount} ${result.pendingCount === 1 ? "upload remains" : "uploads remain"} queued. Retry from Settings → Connectivity.`,
						timeoutMs: 9_000,
					});
				}
			})
			.catch((error) => {
				showToast({
					kind: "error",
					title: "Could not resume private library uploads",
					message: error instanceof Error ? error.message : String(error),
					timeoutMs: 9_000,
				});
			});
	}, [showToast]);

	useEffect(() => {
		const timer = window.setInterval(() => {
			void telemetryDataSource.getStatus().then(setStatus);
			void telemetryDataSource.getLiveBroadcastStatus().then(setLiveBroadcast);
			if (section === "SESSIONS" || section === "OVERLAYS") void telemetryDataSource.getSessions().then(setSessions);
		}, 1_000);
		return () => window.clearInterval(timer);
	}, [section]);

	useEffect(() => {
		const update = (event: Event) => setLiveSettings((event as CustomEvent<LiveSettings>).detail);
		window.addEventListener("trace:live-settings", update);
		return () => window.removeEventListener("trace:live-settings", update);
	}, []);

	useEffect(() => {
		const completedSessionId = status?.completedSessionId;
		if (!completedSessionId || handledCompletedSession.current === completedSessionId) return;
		handledCompletedSession.current = completedSessionId;
		void telemetryDataSource.getSessions().then((nextSessions) => {
			if (!nextSessions.some((session) => session.id === completedSessionId)) return;
			setSessions(nextSessions);
			setSection("SESSIONS");
			setOpenSessionId(completedSessionId);
			setOpenLapIndex(null);
			setSummaryIsCompletion(true);
			setSummarySessionId(completedSessionId);
		});
	}, [status?.completedSessionId]);

	useEffect(() => {
		if (section === "COMPARE") return;
		if (section !== "SESSIONS") {
			updateDiscordReviewActivity(null);
			return;
		}
		if (!openSession) {
			updateDiscordReviewActivity({ kind: "sessions" });
			return;
		}
		updateDiscordReviewActivity({
			kind: openLapIndex == null ? "session" : "lap",
			simulator: openSession.simulatorId,
			track: openSession.track,
			car: openSession.car,
			sessionType: openSession.sessionType,
			lapIndex: openLapIndex,
		});
	}, [openLapIndex, openSession?.car, openSession?.id, openSession?.sessionType, openSession?.simulatorId, openSession?.track, section]);

	useEffect(() => {
		if (!liveBroadcast?.automatic) return;
		if (liveBroadcast.phase === "live" && liveBroadcast.liveSessionId && announcedAutomaticSession.current !== liveBroadcast.liveSessionId) {
			announcedAutomaticSession.current = liveBroadcast.liveSessionId;
			showToast({
				kind: "success",
				title: "Session went live automatically",
				message: liveBroadcast.spectatorUrl ?? "TRACE is publishing the current simulator session.",
				timeoutMs: 6_000,
			});
		}
		if (liveBroadcast.phase === "error" && liveBroadcast.error && announcedAutomaticError.current !== liveBroadcast.error) {
			announcedAutomaticError.current = liveBroadcast.error;
			showToast({ kind: "error", title: "Automatic Go Live failed", message: liveBroadcast.error, timeoutMs: 9_000 });
		}
	}, [liveBroadcast, showToast]);

	return (
		<main className="relative grid h-screen grid-cols-[var(--trace-sidebar)_1fr] grid-rows-[48px_minmax(0,1fr)_38px] bg-trace-base text-trace-text [--trace-sidebar:200px] max-[900px]:[--trace-sidebar:156px]">
			<TitleBar
				status={status}
				liveBroadcast={liveBroadcast}
				liveMode={liveMode}
				onLiveModeChange={(mode) => void selectLiveMode(mode)}
				onStopLive={() => void stopLiveBroadcast()}
				onSelectSimulator={selectSimulator}
				backLabel={openLapIndex == null ? "SESSIONS" : "SESSION"}
				onBack={
					openSession
						? () => {
								if (openLapIndex != null) setOpenLapIndex(null);
								else setOpenSessionId(null);
							}
						: undefined
				}
			/>
			<Navigation
				active={section}
				onChange={(next) => {
					if (next === "COMPARE") setComparisonSelection(null);
					setSection(next);
					if (next !== "SESSIONS") {
						setOpenSessionId(null);
						setOpenLapIndex(null);
					}
				}}
			/>
			<section className="trace-grid overflow-auto p-7">
				{section === "LIVE" && (
					<LivePage
						status={status}
						liveBroadcast={liveBroadcast}
						onStartLive={() => void startActiveBroadcast(liveOptions())}
						onStopLive={() => void stopLiveBroadcast()}
						onCopyLiveLink={() => void copyLiveLink()}
						onOpenLiveLink={() => void openLiveLink()}
						onOpenSessions={() => setSection("SESSIONS")}
						onSetReplayCaptureArmed={(armed) => void setReplayCaptureArmed(armed)}
					/>
				)}
				{section === "SESSIONS" &&
					(openSession ? (
						openLapIndex == null ? (
							<SessionDetail
								session={openSession}
								sessions={sessions}
								onOpenLap={setOpenLapIndex}
								onCompare={(selection) => {
									setComparisonSelection(selection);
									setOpenSessionId(null);
									setOpenLapIndex(null);
									setSection("COMPARE");
								}}
								liveBroadcast={liveBroadcast}
								onShowSummary={() => {
									setSummaryIsCompletion(false);
									setSummarySessionId(openSession.id);
								}}
								onStartLive={() => void startRecordedBroadcast(openSession.id, liveOptions())}
								onStopLive={() => void stopLiveBroadcast()}
								onCopyLiveLink={() => void copyLiveLink()}
								onOpenLiveLink={() => void openLiveLink()}
							/>
						) : (
							<LapVisualizer session={openSession} lapIndex={openLapIndex} />
						)
					) : (
						<SessionsPage
							sessions={sessions}
							onOpen={(sessionId) => {
								setOpenSessionId(sessionId);
								setOpenLapIndex(null);
							}}
							onDeleted={(sessionId) => setSessions((current) => current.filter((session) => session.id !== sessionId))}
							onUpdated={(updated) => setSessions((current) => current.map((session) => (session.id === updated.id ? updated : session)))}
							onImported={async () => setSessions(await telemetryDataSource.getSessions())}
						/>
					))}
				{section === "COMPARE" && (
					<ComparePage sessions={sessions} initialSelection={comparisonSelection} onReviewActivity={updateDiscordReviewActivity} />
				)}
				{section === "STATS" && (
					<StatsPage
						onOpenSession={(session) => {
							setSessions((current) => (current.some((candidate) => candidate.id === session.id) ? current : [session, ...current]));
							setOpenSessionId(session.id);
							setOpenLapIndex(null);
							setSection("SESSIONS");
						}}
					/>
				)}
				{section === "OVERLAYS" && <OverlaysPage sessions={sessions} status={status} />}
				{section === "SETUPS" && <SetupsPage />}
				{section === "SETTINGS" && <SettingsPage onShowChangelog={() => setWhatsNewOpen(true)} />}
			</section>
			<Footer status={status} />
			{starting && <StartupOverlay />}
			{!starting && whatsNewOpen && <WhatsNewDialog version={updater.currentVersion} onClose={closeWhatsNew} />}
			{summarySession && (
				<SessionSummaryModal
					session={summarySession}
					sessions={sessions}
					completed={summaryIsCompletion}
					onClose={() => {
						setSummarySessionId(null);
						setSummaryIsCompletion(false);
					}}
				/>
			)}
			{sharedImportProgress && <SharedSessionImportOverlay progress={sharedImportProgress} />}
		</main>
	);
}

function StartupOverlay() {
	return (
		<div
			className="absolute bottom-[38px] left-[var(--trace-sidebar)] right-0 top-[48px] z-50 grid place-items-center bg-trace-base"
			role="status"
			aria-live="polite"
			aria-label="TRACE is starting"
		>
			<div className="w-full max-w-md border-y border-trace-divider bg-trace-surface px-8 py-7">
				<div className="flex items-center gap-3 font-mono text-[10px] font-black tracking-[.16em] text-trace-accent">
					<span className="size-2 animate-pulse bg-trace-accent" aria-hidden="true" />
					STARTING TRACE
				</div>
				<strong className="mt-4 block text-xl font-black tracking-[-.02em] text-trace-text">Loading your local library</strong>
				<p className="mt-2 text-[13px] leading-6 text-trace-muted">
					Detecting simulators and reading session metadata. Telemetry stays on disk until you open a lap.
				</p>
				<div className="mt-5 h-1 overflow-hidden bg-trace-deep" aria-hidden="true">
					<div className="h-full w-2/5 animate-pulse bg-trace-accent" />
				</div>
			</div>
		</div>
	);
}

function SharedSessionImportOverlay({ progress }: { progress: SharedSessionImportProgress }) {
	const total = progress.totalBytes ?? 0;
	const percentage = total > 0 ? Math.min(100, Math.round((progress.receivedBytes / total) * 100)) : null;
	const title =
		progress.stage === "connecting"
			? "Connecting to shared session"
			: progress.stage === "downloading"
				? "Downloading telemetry"
				: "Adding session to your library";
	const detail =
		progress.stage === "downloading"
			? total > 0
				? `${formatImportBytes(progress.receivedBytes)} of ${formatImportBytes(total)}`
				: `${formatImportBytes(progress.receivedBytes)} downloaded`
			: progress.stage === "importing"
				? "Validating the package and writing its laps."
				: "Preparing a secure download from the shared link.";
	return (
		<ImportProgressOverlay
			eyebrow="SHARED SESSION"
			title={title}
			detail={detail}
			stage={progress.stage.toUpperCase()}
			current={percentage == null ? undefined : progress.receivedBytes}
			total={percentage == null ? undefined : total}
		/>
	);
}

function formatImportBytes(bytes: number) {
	if (bytes === 0) return "0 KB";
	if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
	return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
