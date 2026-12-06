import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { formatTime, localDateKey } from '../lib/taskUtils';

// The arc spans one calendar day: midnight on the left horizon, noon at the top, midnight on the right.
const VIEW_W = 320;
const VIEW_H = 158;
const CX = 160;
const R = 134;
const BASE = 144;
const START_X = CX - R;
const END_X = CX + R;
const RISE_MS = 1200;

const dayFraction = (date) => (date.getHours() * 60 + date.getMinutes()) / 1440;
function pointAt(t) {
  const angle = Math.PI * (1 - t);
  return [CX + R * Math.cos(angle), BASE - R * Math.sin(angle)];
}
const arcTo = (t) => { const [x, y] = pointAt(t); return `M ${START_X} ${BASE} A ${R} ${R} 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)}`; };
const arcFrom = (t) => { const [x, y] = pointAt(t); return `M ${x.toFixed(2)} ${y.toFixed(2)} A ${R} ${R} 0 0 1 ${END_X} ${BASE}`; };

const prefersReducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Eases the sun from the morning horizon to the current time once, on first render. */
function useRisingSun(target) {
  const [value, setValue] = useState(() => (prefersReducedMotion() ? target : 0));
  const [settled, setSettled] = useState(() => prefersReducedMotion());
  useEffect(() => {
    if (settled) return undefined;
    let frame;
    const started = performance.now();
    const step = (time) => {
      const progress = Math.min(1, (time - started) / RISE_MS);
      const eased = 1 - (1 - progress) ** 3;
      setValue(target * eased);
      if (progress < 1) frame = requestAnimationFrame(step);
      else setSettled(true);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [settled, target]);
  return [settled ? target : value, settled];
}

/** Rolls a number toward its new value instead of jumping. */
function useCountUp(target, duration = 500) {
  const [value, setValue] = useState(() => (prefersReducedMotion() ? target : 0));
  const fromRef = useRef(value);
  useEffect(() => {
    const from = fromRef.current;
    if (from === target || prefersReducedMotion()) { fromRef.current = target; setValue(target); return undefined; }
    let frame;
    const started = performance.now();
    const step = (time) => {
      const progress = Math.min(1, (time - started) / duration);
      const next = Math.round(from + (target - from) * (1 - (1 - progress) ** 3));
      fromRef.current = next;
      setValue(next);
      if (progress < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [target, duration]);
  return value;
}

function relativeIn(due, now) {
  const minutes = Math.round((new Date(due) - now) / 60000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `in ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest ? `in ${hours}h ${rest}m` : `in ${hours}h`;
}

const STATE_LABEL = { done: 'Done', late: 'Overdue', open: 'Upcoming', next: 'Next up' };

function ArcGraphic({ sunT, settled = true, markers, label, nowLabel, interactive = false, pinnedId = null, sunOpacity = 1 }) {
  const [hovered, setActive] = useState(null);
  const active = hovered ?? pinnedId;
  const glowId = `arc-sun-glow-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [sunX, sunY] = pointAt(sunT);
  const isNight = sunT < 0.25 || sunT > 0.75;
  const ticks = [0.25, 0.5, 0.75].map((t) => {
    const [ox, oy] = pointAt(t);
    const angle = Math.PI * (1 - t);
    return { t, x1: ox, y1: oy, x2: ox - 7 * Math.cos(angle), y2: oy + 7 * Math.sin(angle), lx: ox - 22 * Math.cos(angle), ly: oy + 22 * Math.sin(angle) + 4 };
  });
  const tickLabels = { 0.25: '6 AM', 0.5: 'Noon', 0.75: '6 PM' };

  const tip = active === 'sun'
    ? { id: 'sun', x: sunX, y: sunY, title: 'Now', meta: nowLabel, state: 'now' }
    : markers.filter((marker) => marker.id === active).map((marker) => {
      const [x, y] = pointAt(marker.t);
      return { id: marker.id, x, y, title: marker.title, meta: marker.time, state: marker.state };
    })[0];

  const hoverProps = (id) => (interactive ? {
    tabIndex: 0,
    onMouseEnter: () => setActive(id),
    onMouseLeave: () => setActive((current) => (current === id ? null : current)),
    onFocus: () => setActive(id),
    onBlur: () => setActive((current) => (current === id ? null : current)),
  } : {});

  return <div className={`day-arc-stage${isNight ? ' is-night' : ''}`}>
    <svg className="day-arc-svg" viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} role={interactive ? 'group' : 'img'} aria-label={label}>
      <defs>
        <radialGradient id={glowId}>
          <stop offset="0%" className="arc-glow-stop" style={{ stopOpacity: 0.55 }} />
          <stop offset="100%" className="arc-glow-stop" style={{ stopOpacity: 0 }} />
        </radialGradient>
      </defs>
      <line x1="6" x2="314" y1={BASE} y2={BASE} className="arc-horizon" />
      <path d={arcFrom(sunT)} className="arc-track" />
      <path d={arcTo(sunT)} className="arc-elapsed" />
      {ticks.map((tick) => <g key={tick.t} className="arc-tick">
        <line x1={tick.x1} y1={tick.y1} x2={tick.x2} y2={tick.y2} />
        <text x={tick.lx} y={tick.ly} textAnchor="middle">{tickLabels[tick.t]}</text>
      </g>)}
      {markers.map((marker, index) => {
        const [x, y] = pointAt(marker.t);
        const style = settled ? undefined : { '--delay': `${RISE_MS * 0.7 + index * 90}ms` };
        return <g
          key={marker.id}
          className={`arc-marker is-${marker.state}${active === marker.id ? ' is-active' : ''}`}
          style={style}
          role={interactive ? 'img' : undefined}
          aria-label={interactive ? `${marker.title}, ${marker.time}, ${STATE_LABEL[marker.state].toLowerCase()}` : undefined}
          {...hoverProps(marker.id)}
        >
          <circle cx={x} cy={y} r="13" className="arc-marker-hit" />
          {marker.state === 'next' && <circle cx={x} cy={y} r="5.5" className="arc-marker-ping" />}
          <circle cx={x} cy={y} r="5.5" className="arc-marker-dot" />
        </g>;
      })}
      <g className={`arc-sun-group${active === 'sun' ? ' is-active' : ''}`} style={sunOpacity < 1 ? { opacity: sunOpacity } : undefined}
        {...hoverProps('sun')} role={interactive ? 'img' : undefined} aria-label={interactive ? `Now, ${nowLabel}` : undefined}>
        <circle cx={sunX} cy={sunY} r="26" fill={`url(#${glowId})`} className="arc-sun-glow" />
        <circle cx={sunX} cy={sunY} r="15" className="arc-sun-halo" />
        <circle cx={sunX} cy={sunY} r="8.5" className="arc-sun" />
      </g>
    </svg>
    {tip && <div
      key={tip.id}
      className={`arc-tooltip is-${tip.state}${tip.x < 80 ? ' is-left' : tip.x > VIEW_W - 80 ? ' is-right' : ''}`}
      style={{ left: `${(tip.x / VIEW_W) * 100}%`, top: `${(tip.y / VIEW_H) * 100}%` }}
      aria-hidden="true"
    >
      <strong>{tip.title}</strong>
      <span>{tip.meta}{tip.state !== 'now' && <em>{STATE_LABEL[tip.state]}</em>}</span>
    </div>}
  </div>;
}

/** Today's tasks plotted against the sun's path, with the next task called out underneath. */
export default function DayArc({ tasks }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 60000);
    return () => window.clearInterval(timer);
  }, []);

  const todayKey = localDateKey(now);
  const todays = useMemo(() => tasks
    .filter((task) => task.due_at && localDateKey(new Date(task.due_at)) === todayKey)
    .sort((a, b) => new Date(a.due_at) - new Date(b.due_at)), [tasks, todayKey]);
  const next = todays.find((task) => !task.completed && new Date(task.due_at) >= now);
  const markers = todays.map((task) => {
    const due = new Date(task.due_at);
    const state = task.completed ? 'done' : due < now ? 'late' : task === next ? 'next' : 'open';
    return { id: task.id, title: task.title, time: formatTime(due), t: dayFraction(due), state };
  });
  const [sunT, settled] = useRisingSun(dayFraction(now));
  const done = todays.filter((task) => task.completed).length;
  const shownDone = useCountUp(done);
  const late = markers.filter((marker) => marker.state === 'late').length;
  const percent = todays.length ? Math.round((done / todays.length) * 100) : 0;
  const allDone = todays.length > 0 && done === todays.length;
  const label = todays.length
    ? `Today's timeline. ${todays.length} ${todays.length === 1 ? 'task is' : 'tasks are'} due today, ${done} done. It is ${formatTime(now)}.`
    : `Today's timeline. No tasks are due today. It is ${formatTime(now)}.`;

  const nextKey = next ? `next-${next.id}` : late ? 'late' : allDone ? 'done' : 'empty';

  return <section className={`day-arc${allDone ? ' is-complete' : ''}`} aria-label="Today at a glance">
    <ArcGraphic sunT={sunT} settled={settled} markers={markers} label={label} nowLabel={formatTime(now)} interactive />
    <div className="day-arc-caption">
      <p className="day-arc-count" aria-live="polite">
        <strong>{shownDone}</strong><span>/{todays.length}</span> done today
      </p>
      <p className="day-arc-next" key={nextKey}>
        {next ? <>Next: <strong>{next.title}</strong> <span className="day-arc-when">{relativeIn(next.due_at, now)}</span></>
          : late ? <span className="day-arc-late">{late} {late === 1 ? 'task' : 'tasks'} from earlier still open</span>
          : allDone ? <span className="day-arc-celebrate">All done for today 🎉</span>
          : 'Nothing scheduled — enjoy the free time'}
      </p>
    </div>
    {todays.length > 0 && <div className="day-arc-progress" role="progressbar" aria-label="Today's progress"
      aria-valuemin={0} aria-valuemax={todays.length} aria-valuenow={done}>
      <span style={{ width: `${percent}%` }} />
    </div>}
  </section>;
}

const DEMO_TASKS = [
  { id: 'a', title: 'Morning review', time: '8:30 AM', t: 8.5 / 24 },
  { id: 'b', title: 'Send draft', time: '11:00 AM', t: 11 / 24 },
  { id: 'c', title: 'Team sync', time: '2:00 PM', t: 14 / 24 },
  { id: 'd', title: 'Gym', time: '6:30 PM', t: 18.5 / 24 },
];
const DEMO_CYCLE_MS = 14000;
const DEMO_STILL_T = 12.75 / 24;

/** Maps one loop of the demo onto a day: a quick sunrise, an unhurried daytime, then a quick sunset. */
function demoDayAt(phase) {
  if (phase < 0.08) return (phase / 0.08) * 0.25;
  if (phase < 0.88) return 0.25 + ((phase - 0.08) / 0.8) * 0.55;
  return 0.8 + ((phase - 0.88) / 0.12) * 0.2;
}

/** Plays an example day on a loop: the sun crosses the sky and ticks tasks off as it passes them. */
function useDemoDay(ref) {
  const [reduced] = useState(prefersReducedMotion);
  const [t, setT] = useState(() => (reduced ? DEMO_STILL_T : 0.25));
  useEffect(() => {
    if (reduced) return undefined;
    let frame;
    // Start the loop at dawn rather than midnight so the first thing people see is the sun coming up.
    const started = performance.now() - 0.08 * DEMO_CYCLE_MS;
    const step = (time) => {
      // Skip the work while the illustration is hidden (for example on narrow screens).
      if (ref.current?.offsetParent) setT(demoDayAt(((time - started) % DEMO_CYCLE_MS) / DEMO_CYCLE_MS));
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [reduced, ref]);
  return t;
}

/** Animated example for the sign-in page: a sample day, clearly not the user's data. */
export function DayArcIllustration() {
  const ref = useRef(null);
  const sunT = useDemoDay(ref);
  const next = DEMO_TASKS.find((task) => task.t > sunT);
  const markers = DEMO_TASKS.map((task) => ({ ...task, state: task.t <= sunT ? 'done' : task === next ? 'next' : 'open' }));
  // Fade the sun at the horizon so the jump from midnight back to midnight isn't visible.
  const sunOpacity = Math.max(0, Math.min(1, sunT / 0.06, (1 - sunT) / 0.06));
  // The demo clock moves in 5-minute steps so the digits stay readable.
  const minutes = Math.floor((sunT * 1440) / 5) * 5;
  const clock = `${((Math.floor(minutes / 60) + 11) % 12) + 1}:${String(minutes % 60).padStart(2, '0')} ${minutes < 720 ? 'AM' : 'PM'}`;
  const done = markers.filter((marker) => marker.state === 'done').length;
  return <div className="day-arc day-arc-illustration" aria-hidden="true" ref={ref}>
    <ArcGraphic sunT={sunT} markers={markers} label="" sunOpacity={sunOpacity} />
    <div className="demo-caption">
      <span className="demo-clock">{clock}</span>
      <span className="demo-next" key={next?.id ?? 'rest'}>
        {next ? <>Next: <strong>{next.title}</strong> · {next.time}</> : <>All {done} done. Evening’s yours.</>}
      </span>
    </div>
  </div>;
}
