import { useMemo } from "react";
import { PageIntro, SectionHeading } from "../../components/layout";
import type { RecordedSessionSummary } from "../../data-source";
import { formatCompactSessionDate, formatLapDurationNs, formatSessionType } from "../sessions/session-components";
import { calculateDrivingStats, type CombinationStat } from "./stats";

export interface CombinationStatsIdentity {
	simulatorId: string;
	simulatorName: string;
	car: string;
	track: string;
}

function formatSpread(durationNs?: number) {
	return durationNs == null ? "—" : `±${(durationNs / 1_000_000_000).toFixed(3)}s`;
}

function conditions(session?: RecordedSessionSummary) {
	if (!session) return "Conditions unavailable";
	return (
		[
			session.weatherName,
			session.ambientTemperatureC ? `${session.ambientTemperatureC} air` : null,
			session.roadTemperatureC ? `${session.roadTemperatureC} track` : null,
			session.trackGripPercent != null ? `${Math.round(session.trackGripPercent)}% grip` : null,
		]
			.filter(Boolean)
			.join(" · ") || "Conditions unavailable"
	);
}

function PaceTrend({ record }: { record: CombinationStat }) {
	if (record.points.length < 2) return <div className="py-5 text-[12px] text-trace-dim">A second session will start the pace trend.</div>;
	const values = record.points.map((point) => point.bestLapNs);
	const minimum = Math.min(...values);
	const maximum = Math.max(...values);
	const range = Math.max(1, maximum - minimum);
	const points = record.points.map((point, index) => ({
		x: record.points.length === 1 ? 0 : (index / (record.points.length - 1)) * 100,
		y: 6 + ((point.bestLapNs - minimum) / range) * 38,
	}));
	return (
		<svg viewBox="0 0 100 50" preserveAspectRatio="none" className="h-20 w-full" aria-label={`${formatSessionType(record.sessionType)} pace trend`}>
			<line x1="0" y1="25" x2="100" y2="25" stroke="currentColor" strokeWidth="1" vectorEffect="non-scaling-stroke" className="text-trace-divider" />
			<polyline
				points={points.map((point) => `${point.x},${point.y}`).join(" ")}
				fill="none"
				stroke="currentColor"
				strokeWidth="2"
				vectorEffect="non-scaling-stroke"
				className="text-trace-purple"
			/>
			{points.map((point, index) => (
				<circle
					key={`${point.x}-${point.y}`}
					cx={point.x}
					cy={point.y}
					r={index === points.length - 1 ? 2.5 : 1.8}
					fill="currentColor"
					className="text-trace-purple"
				/>
			))}
		</svg>
	);
}

export function CombinationStatsDetail({
	identity,
	sessions,
	onBack,
	onOpenSession,
}: {
	identity: CombinationStatsIdentity;
	sessions: RecordedSessionSummary[];
	onBack: () => void;
	onOpenSession: (session: RecordedSessionSummary) => void;
}) {
	const matchingSessions = useMemo(
		() => sessions.filter((session) => session.simulatorId === identity.simulatorId && session.car === identity.car && session.track === identity.track),
		[identity.car, identity.simulatorId, identity.track, sessions],
	);
	const records = useMemo(() => calculateDrivingStats(matchingSessions).combinations, [matchingSessions]);
	const sessionsById = useMemo(() => new Map(matchingSessions.map((session) => [session.id, session])), [matchingSessions]);
	const history = records
		.flatMap((record) => record.points.map((point) => ({ ...point, record, session: sessionsById.get(point.sessionId) })))
		.filter((entry): entry is typeof entry & { session: RecordedSessionSummary } => entry.session != null)
		.sort((left, right) => new Date(right.startedAt).getTime() - new Date(left.startedAt).getTime());

	return (
		<div className="mx-auto w-full max-w-[1500px] pb-16">
			<button type="button" onClick={onBack} className="mb-3 px-1 py-2 text-[11px] font-extrabold tracking-[.1em] text-trace-muted hover:text-white">
				← BACK TO STATS
			</button>
			<PageIntro
				index="03"
				eyebrow="CAR / TRACK RECORDS"
				title={identity.car}
				description={`${identity.track} · ${identity.simulatorName}. Personal bests and pace are kept separate for every session type.`}
			/>

			<div className="mt-8">
				<SectionHeading index="01">SESSION-TYPE RECORDS</SectionHeading>
				<div className="mt-3 grid grid-cols-2 gap-4 max-[950px]:grid-cols-1">
					{records.map((record) => {
						const bestSession = sessionsById.get(record.bestSessionId);
						const validRate = record.lapCount > 0 ? Math.round((record.validLapCount / record.lapCount) * 100) : 0;
						return (
							<article key={record.key} className="border border-trace-divider bg-trace-surface">
								<header className="flex items-center justify-between gap-4 border-b border-trace-divider px-4 py-3">
									<strong className="text-[12px] font-extrabold tracking-[.1em] text-trace-text">
										{formatSessionType(record.sessionType)}
									</strong>
									<span className="font-mono text-[10px] text-trace-muted">
										{record.sessionCount} SESS · {record.lapCount} LAPS
									</span>
								</header>
								<div className="p-4">
									<div className="text-[10px] font-extrabold tracking-[.12em] text-trace-muted">PERSONAL BEST</div>
									<div className="mt-2 font-mono text-[28px] font-bold leading-none text-trace-purple">
										{formatLapDurationNs(record.bestLapNs)}
									</div>
									<div className="mt-5 grid grid-cols-4 border border-trace-divider max-[650px]:grid-cols-2">
										{[
											["THEORETICAL", record.theoreticalBestNs == null ? "—" : formatLapDurationNs(record.theoreticalBestNs)],
											["MEDIAN", formatLapDurationNs(record.medianLapNs)],
											["CONSISTENCY", formatSpread(record.consistencyNs)],
											["VALID LAPS", `${validRate}%`],
										].map(([label, value]) => (
											<div
												key={label}
												className="min-w-0 border-r border-trace-divider p-3 last:border-r-0 max-[650px]:even:border-r-0 max-[650px]:[&:nth-child(-n+2)]:border-b"
											>
												<div className="truncate text-[9px] font-extrabold tracking-[.08em] text-trace-dim">{label}</div>
												<div className="mt-2 truncate font-mono text-[12px] font-bold text-trace-soft">{value}</div>
											</div>
										))}
									</div>
									<div className="mt-4 border-l-2 border-trace-divider pl-3 text-[11px] text-trace-muted">
										<div>{formatCompactSessionDate(record.bestStartedAt)}</div>
										<div className="mt-1">{conditions(bestSession)}</div>
									</div>
									<div className="mt-4 border-t border-trace-divider pt-3">
										<PaceTrend record={record} />
									</div>
									<button
										type="button"
										onClick={() => bestSession && onOpenSession(bestSession)}
										disabled={!bestSession}
										className="mt-3 border border-trace-divider px-3 py-2 text-[10px] font-extrabold tracking-[.08em] text-trace-soft hover:border-trace-purple hover:text-white"
									>
										OPEN PB SESSION →
									</button>
								</div>
							</article>
						);
					})}
				</div>
			</div>

			<div className="mt-9">
				<SectionHeading index="02">SESSION HISTORY</SectionHeading>
				<div className="mt-3 border border-trace-divider bg-trace-surface">
					<div className="grid grid-cols-[minmax(170px,1fr)_140px_130px] gap-4 border-b border-trace-divider px-4 py-3 text-[10px] font-extrabold tracking-[.1em] text-trace-dim">
						<span>DATE</span>
						<span>SESSION</span>
						<span>BEST LAP</span>
					</div>
					<div className="divide-y divide-trace-divider">
						{history.map((entry) => (
							<button
								key={entry.sessionId}
								type="button"
								onClick={() => onOpenSession(entry.session)}
								className="grid w-full grid-cols-[minmax(170px,1fr)_140px_130px] items-center gap-4 px-4 py-3 text-left hover:bg-trace-raised"
							>
								<span className="min-w-0">
									<strong className="block truncate text-[12px] text-trace-text">{formatCompactSessionDate(entry.startedAt)}</strong>
									<span className="mt-0.5 block truncate text-[10px] text-trace-muted">{entry.session?.driver || "You"}</span>
								</span>
								<span className="text-[11px] font-bold text-trace-soft">{formatSessionType(entry.record.sessionType)}</span>
								<strong
									className={`font-mono text-[13px] ${entry.bestLapNs === entry.record.bestLapNs ? "text-trace-purple" : "text-trace-soft"}`}
								>
									{formatLapDurationNs(entry.bestLapNs)}
								</strong>
							</button>
						))}
					</div>
				</div>
			</div>
		</div>
	);
}
