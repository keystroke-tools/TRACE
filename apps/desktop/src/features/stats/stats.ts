import type { RecordedSessionSummary } from "../../data-source";

export interface RankedDrivingItem {
	key: string;
	label: string;
	detail?: string;
	sessionCount: number;
	lapCount: number;
}

export interface ComboSessionPoint {
	sessionId: string;
	startedAt: string;
	bestLapNs: number;
}

export interface CombinationStat {
	key: string;
	simulatorId: string;
	simulatorName: string;
	track: string;
	car: string;
	sessionType: string;
	sessionCount: number;
	lapCount: number;
	validLapCount: number;
	bestLapNs: number;
	medianLapNs: number;
	consistencyNs?: number;
	theoreticalBestNs?: number;
	bestSessionId: string;
	bestStartedAt: string;
	bestDriver?: string | null;
	points: ComboSessionPoint[];
}

export interface DrivingStats {
	sessionCount: number;
	lapCount: number;
	drivingTimeNs: number;
	combinationCount: number;
	simulators: RankedDrivingItem[];
	sessionTypes: RankedDrivingItem[];
	tracks: RankedDrivingItem[];
	cars: RankedDrivingItem[];
	combinations: CombinationStat[];
}

export type StatsTimeRange = "all" | "30" | "90" | "365";

export interface StatsSessionFilters {
	simulatorId?: string;
	sessionType?: string;
	timeRange?: StatsTimeRange;
	focusKind?: "car" | "track";
	focusKey?: string;
}

function isDrivenSession(session: RecordedSessionSummary) {
	const source = session.source.toLocaleLowerCase();
	return !source.includes("import") && !source.includes("replay");
}

export function normalizeStatsSessionType(value: string) {
	const type = value
		.trim()
		.toLocaleLowerCase()
		.replace(/[\s_-]+/g, "_");
	if (!type) return "unknown";
	if (type === "qualify" || type === "qualification") return "qualifying";
	if (type === "time_attack" || type === "time_trial") return "hotlap";
	return type;
}

export function filterStatsSessions(sessions: RecordedSessionSummary[], filters: StatsSessionFilters, nowMs = Date.now()) {
	const cutoffDays = filters.timeRange === "all" || filters.timeRange == null ? null : Number(filters.timeRange);
	const cutoffMs = cutoffDays == null ? null : nowMs - cutoffDays * 86_400_000;
	return sessions.filter((session) => {
		if (!isDrivenSession(session)) return false;
		if (filters.simulatorId && session.simulatorId !== filters.simulatorId) return false;
		if (filters.sessionType && normalizeStatsSessionType(session.sessionType) !== normalizeStatsSessionType(filters.sessionType)) return false;
		if (cutoffMs != null) {
			const startedAt = new Date(session.startedAt).getTime();
			if (!Number.isFinite(startedAt) || startedAt < cutoffMs) return false;
		}
		if (filters.focusKind && filters.focusKey) {
			const value = filters.focusKind === "car" ? session.car : session.track;
			if (`${session.simulatorId}\u0000${value}` !== filters.focusKey) return false;
		}
		return true;
	});
}

function completedLaps(session: RecordedSessionSummary) {
	return session.laps.filter((lap) => typeof lap.durationNs === "number" && lap.durationNs > 0);
}

function sectorCount(lap: RecordedSessionSummary["laps"][number]) {
	return new Set(lap.sectors.map((sector) => sector.index)).size;
}

function expectedSectorCounts(sessions: RecordedSessionSummary[]) {
	const frequencies = new Map<string, Map<number, number>>();
	for (const session of sessions) {
		const key = [session.simulatorId, session.track, session.car].join("\u0000");
		const counts = frequencies.get(key) ?? new Map<number, number>();
		for (const lap of completedLaps(session)) {
			if (lap.validity === "invalid") continue;
			const count = sectorCount(lap);
			if (count > 0) counts.set(count, (counts.get(count) ?? 0) + 1);
		}
		frequencies.set(key, counts);
	}
	return new Map(
		[...frequencies].flatMap(([key, counts]) => {
			const expected = [...counts].sort((left, right) => right[1] - left[1] || right[0] - left[0])[0]?.[0];
			return expected == null ? [] : [[key, expected] as const];
		}),
	);
}

function paceLaps(session: RecordedSessionSummary, expectedSectors?: number) {
	return completedLaps(session).filter((lap) => lap.validity !== "invalid" && (expectedSectors == null || sectorCount(lap) === expectedSectors));
}

function rank(
	sessions: RecordedSessionSummary[],
	identity: (session: RecordedSessionSummary) => { key: string; label: string; detail?: string },
): RankedDrivingItem[] {
	const values = new Map<string, RankedDrivingItem>();
	for (const session of sessions) {
		const item = identity(session);
		const current = values.get(item.key) ?? { ...item, sessionCount: 0, lapCount: 0 };
		current.sessionCount += 1;
		current.lapCount += completedLaps(session).length;
		values.set(item.key, current);
	}
	return [...values.values()].sort(
		(left, right) => right.lapCount - left.lapCount || right.sessionCount - left.sessionCount || left.label.localeCompare(right.label),
	);
}

export function calculateDrivingStats(allSessions: RecordedSessionSummary[]): DrivingStats {
	const sessions = allSessions.filter(isDrivenSession);
	const sectorCounts = expectedSectorCounts(sessions);
	const combinations = new Map<string, CombinationStat & { paceLapDurationsNs: number[]; bestSectorDurationsNs: Map<number, number> }>();
	let lapCount = 0;
	let drivingTimeNs = 0;

	for (const session of sessions) {
		const completed = completedLaps(session);
		const identityKey = [session.simulatorId, session.track, session.car].join("\u0000");
		const sessionType = normalizeStatsSessionType(session.sessionType);
		const key = `${identityKey}\u0000${sessionType}`;
		const laps = paceLaps(session, sectorCounts.get(identityKey));
		lapCount += completed.length;
		drivingTimeNs += completed.reduce((total, lap) => total + (lap.durationNs ?? 0), 0);
		if (laps.length === 0) continue;
		const bestLapNs = Math.min(...laps.map((lap) => lap.durationNs as number));
		const paceLapDurationsNs = laps.map((lap) => lap.durationNs as number);
		const current = combinations.get(key);
		if (!current) {
			const bestSectorDurationsNs = new Map<number, number>();
			for (const lap of laps) {
				for (const sector of lap.sectors) {
					if (sector.durationNs <= 0) continue;
					bestSectorDurationsNs.set(sector.index, Math.min(bestSectorDurationsNs.get(sector.index) ?? Number.POSITIVE_INFINITY, sector.durationNs));
				}
			}
			combinations.set(key, {
				key,
				simulatorId: session.simulatorId,
				simulatorName: session.simulatorName,
				track: session.track,
				car: session.car,
				sessionType,
				sessionCount: 1,
				lapCount: completed.length,
				validLapCount: laps.length,
				bestLapNs,
				medianLapNs: bestLapNs,
				bestSessionId: session.id,
				bestStartedAt: session.startedAt,
				bestDriver: session.driver,
				points: [{ sessionId: session.id, startedAt: session.startedAt, bestLapNs }],
				paceLapDurationsNs,
				bestSectorDurationsNs,
			});
			continue;
		}
		current.sessionCount += 1;
		current.lapCount += completed.length;
		current.validLapCount += laps.length;
		current.paceLapDurationsNs.push(...paceLapDurationsNs);
		for (const lap of laps) {
			for (const sector of lap.sectors) {
				if (sector.durationNs <= 0) continue;
				current.bestSectorDurationsNs.set(
					sector.index,
					Math.min(current.bestSectorDurationsNs.get(sector.index) ?? Number.POSITIVE_INFINITY, sector.durationNs),
				);
			}
		}
		current.points.push({ sessionId: session.id, startedAt: session.startedAt, bestLapNs });
		if (bestLapNs < current.bestLapNs) {
			current.bestLapNs = bestLapNs;
			current.bestSessionId = session.id;
			current.bestStartedAt = session.startedAt;
			current.bestDriver = session.driver;
		}
	}

	const combinationList = [...combinations.values()]
		.map((combination): CombinationStat => {
			const sortedDurations = [...combination.paceLapDurationsNs].sort((left, right) => left - right);
			const middle = Math.floor(sortedDurations.length / 2);
			const medianLapNs =
				sortedDurations.length % 2 === 0 ? ((sortedDurations[middle - 1] ?? 0) + (sortedDurations[middle] ?? 0)) / 2 : (sortedDurations[middle] ?? 0);
			const meanLapNs = sortedDurations.reduce((total, duration) => total + duration, 0) / sortedDurations.length;
			const variance = sortedDurations.reduce((total, duration) => total + (duration - meanLapNs) ** 2, 0) / sortedDurations.length;
			const expectedSectors = sectorCounts.get([combination.simulatorId, combination.track, combination.car].join("\u0000"));
			const theoreticalBestNs =
				expectedSectors != null && combination.bestSectorDurationsNs.size === expectedSectors
					? [...combination.bestSectorDurationsNs.values()].reduce((total, duration) => total + duration, 0)
					: undefined;
			const { paceLapDurationsNs: _durations, bestSectorDurationsNs: _sectors, ...stat } = combination;
			return {
				...stat,
				medianLapNs,
				consistencyNs: sortedDurations.length > 1 ? Math.sqrt(variance) : undefined,
				theoreticalBestNs,
				points: combination.points.sort((left, right) => new Date(left.startedAt).getTime() - new Date(right.startedAt).getTime()),
			};
		})
		.sort((left, right) => left.car.localeCompare(right.car) || left.track.localeCompare(right.track) || left.sessionType.localeCompare(right.sessionType));
	const combinationCount = new Set(combinationList.map((combination) => [combination.simulatorId, combination.track, combination.car].join("\u0000"))).size;

	return {
		sessionCount: sessions.length,
		lapCount,
		drivingTimeNs,
		combinationCount,
		simulators: rank(sessions, (session) => ({ key: session.simulatorId, label: session.simulatorName })),
		sessionTypes: rank(sessions, (session) => {
			const type = normalizeStatsSessionType(session.sessionType);
			return { key: type, label: type };
		}),
		tracks: rank(sessions, (session) => ({ key: `${session.simulatorId}\u0000${session.track}`, label: session.track, detail: session.simulatorName })),
		cars: rank(sessions, (session) => ({ key: `${session.simulatorId}\u0000${session.car}`, label: session.car, detail: session.simulatorName })),
		combinations: combinationList,
	};
}
