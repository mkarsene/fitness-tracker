import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { computeProgress, fallbackDaily, localDate } from "../../supabase/functions/_shared/logic.ts";
import { type CatchUp, catchUp, composeDay, DEFAULT_ROUTINE, strengthMinutes, tripOn } from "../../supabase/functions/_shared/routine.ts";
import { api, ApiError, auth, setUnauthorizedHandler } from "./api.ts";
import { local, type OutboxItem } from "./db.ts";
import type { DailyRow, LogRow, LogTable, Progress, Routine, Snapshot, Trip } from "./types.ts";

interface Store {
  authed: boolean;
  snap: Snapshot | null;
  online: boolean;
  syncing: boolean;
  pending: number;
  lastError: string | null;
  today: string;
  progress: Progress | null;
  daily: DailyRow | null;
  routine: Routine;
  trip: Trip | null; // the trip you are on today
  catchUp: CatchUp | null;
  login(token: string): Promise<void>;
  logout(all?: boolean): Promise<void>;
  sync(): Promise<void>;
  save(table: LogTable, row: LogRow): Promise<void>;
  setSnap(s: Snapshot): Promise<void>;
  runReview(force?: boolean): Promise<void>;
  saveRoutine(r: Routine): Promise<void>;
}

const Ctx = createContext<Store | null>(null);
export const useStore = () => useContext(Ctx)!;

const TABLE_KEY: Record<LogTable, "workouts" | "weights" | "meals"> = { workouts: "workouts", weights: "weights", meals: "meals" };

/** Put pending local rows on top of a server snapshot (they win until sent). */
function overlay(s: Snapshot, items: OutboxItem[]): Snapshot {
  const next = { ...s, workouts: [...s.workouts], weights: [...s.weights], meals: [...s.meals] };
  for (const it of items) {
    const k = TABLE_KEY[it.table];
    const list = next[k] as LogRow[];
    const i = list.findIndex((r) => r.id === it.row.id);
    if (it.row.deleted) {
      if (i >= 0) list.splice(i, 1);
    } else if (i >= 0) list[i] = it.row;
    else list.push(it.row);
  }
  return next;
}

export function StoreProvider({ children }: { children: ReactNode }) {
  const [authed, setAuthed] = useState(!!auth.token);
  const [snap, setSnapState] = useState<Snapshot | null>(null);
  const [online, setOnline] = useState(navigator.onLine);
  const [syncing, setSyncing] = useState(false);
  const [pending, setPending] = useState(0);
  const [lastError, setLastError] = useState<string | null>(null);
  const syncLock = useRef<Promise<void> | null>(null);
  const reviewTried = useRef<string | null>(null);
  const tzTried = useRef<string | null>(null);

  const tz = snap?.profile?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  const today = localDate(tz);

  const setSnap = useCallback(async (s: Snapshot) => {
    const items = await local.pending();
    const merged = overlay(s, items);
    setPending(items.length);
    setSnapState(merged);
    await local.saveSnapshot(s);
  }, []);

  const sync = useCallback(async () => {
    if (!auth.token) return;
    if (syncLock.current) return syncLock.current;
    const run = (async () => {
      setSyncing(true);
      try {
        const items = await local.pending();
        let s: Snapshot;
        if (items.length) {
          const body = { workouts: [] as LogRow[], weights: [] as LogRow[], meals: [] as LogRow[] };
          for (const it of items) body[TABLE_KEY[it.table]].push(it.row);
          s = await api<Snapshot>("/sync", body);
          await local.ack(items);
        } else {
          s = await api<Snapshot>("/bootstrap");
        }
        await setSnap(s);
        setLastError(null);
      } catch (e) {
        if (e instanceof ApiError && e.status !== 0) setLastError(e.message);
      } finally {
        setSyncing(false);
        syncLock.current = null;
      }
    })();
    syncLock.current = run;
    return run;
  }, [setSnap]);

  const save = useCallback(async (table: LogTable, row: LogRow) => {
    await local.queue(table, row);
    const base = await local.snapshot();
    if (base) await setSnap(base);
    if (navigator.onLine) void sync();
  }, [setSnap, sync]);

  const runReview = useCallback(async (force = false) => {
    const daily = await api<DailyRow>("/daily/review", { force });
    setSnapState((s) => (s ? { ...s, daily } : s));
    const base = await local.snapshot();
    if (base) await local.saveSnapshot({ ...base, daily });
  }, []);

  const login = useCallback(async (token: string) => {
    auth.set(token);
    if (location.hash !== "#/today") location.hash = "#/today";
    setAuthed(true);
    await sync();
  }, [sync]);

  const logout = useCallback(async (all = false) => {
    try {
      await api(all ? "/auth/logout-all" : "/auth/logout", {});
    } catch { /* offline: still log out locally */ }
    auth.set(null);
    await local.clear();
    setSnapState(null);
    setAuthed(false);
  }, []);

  // Boot: show cached data instantly, then sync.
  useEffect(() => {
    setUnauthorizedHandler(() => setAuthed(false));
    void (async () => {
      const cached = await local.snapshot();
      if (cached) await setSnap(cached);
      if (auth.token) await sync();
    })();
    const up = () => {
      setOnline(true);
      void sync();
    };
    const down = () => setOnline(false);
    const visible = () => document.visibilityState === "visible" && navigator.onLine && void sync();
    addEventListener("online", up);
    addEventListener("offline", down);
    document.addEventListener("visibilitychange", visible);
    return () => {
      removeEventListener("online", up);
      removeEventListener("offline", down);
      document.removeEventListener("visibilitychange", visible);
    };
  }, [setSnap, sync]);

  // Progress: server value, recomputed locally when there are unsent workouts.
  const progress = useMemo<Progress | null>(() => {
    if (!snap?.active) return null;
    if (!pending) return snap.progress;
    const since = snap.active.activated_at ? localDate(tz, new Date(snap.active.activated_at)) : null;
    return computeProgress(snap.active.plan.ladders, snap.active.baseline, snap.workouts, since);
  }, [snap, pending, tz]);

  const routine = snap?.routine ?? DEFAULT_ROUTINE;
  const trip = tripOn(routine.trips, today);
  const extra = useMemo(() => (snap ? catchUp(routine.trips, snap.meals, snap.workouts, today) : null), [snap, routine, today]);

  /** Saves the week or a trip, then rebuilds today's session with it. */
  const saveRoutine = useCallback(async (r: Routine) => {
    await api("/settings", { routine: r });
    await runReview(true).catch(() => undefined);
    await setSnap(await api<Snapshot>("/bootstrap"));
  }, [runReview, setSnap]);

  // Follow the phone's time zone, so "today" is right while travelling.
  const profileTz = snap?.profile?.timezone;
  useEffect(() => {
    const device = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!online || !profileTz || profileTz === device || tzTried.current === device) return;
    tzTried.current = device;
    void (async () => {
      await api("/settings", { timezone: device });
      await sync();
    })().catch(() => undefined);
  }, [online, profileTz, sync]);

  // Today's plan: the coach's if we have it, else the offline fallback.
  const daily = useMemo<DailyRow | null>(() => {
    if (!snap?.active || !progress) return null;
    if (snap.daily?.date === today) return snap.daily;
    return {
      date: today,
      generated_by: "offline",
      plan: composeDay(
        fallbackDaily(snap.active.plan, progress, snap.workouts, today,
          online ? "Getting today's plan from your coach…" : "You're offline, so this is your standard plan.", strengthMinutes(routine)),
        { date: today, routine, plan: snap.active.plan, progress, catchUp: extra },
      ),
    };
  }, [snap, progress, today, online, routine, extra]);

  // Ask for today's review once per day when online and it hasn't run yet.
  useEffect(() => {
    if (!online || !snap?.active || snap.daily?.date === today || reviewTried.current === today) return;
    reviewTried.current = today;
    void runReview().catch(() => undefined);
  }, [online, snap, today, runReview]);

  const value: Store = { authed, snap, online, syncing, pending, lastError, today, progress, daily, routine, trip, catchUp: extra, saveRoutine, login, logout, sync, save, setSnap, runReview };
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}
