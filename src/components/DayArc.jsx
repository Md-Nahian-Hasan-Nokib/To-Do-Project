import { useEffect, useMemo, useState } from 'react';
import { formatTime, localDateKey } from '../lib/taskUtils';

// The arc spans one calendar day: midnight on the left horizon, noon at the top, midnight on the right.
const CX = 160;
const R = 134;
const BASE = 144;
const START_X = CX - R;
const END_X = CX + R;

const dayFraction = (date) => (date.getHours() * 60 + date.getMinutes()) / 1440;
function pointAt(t) {
  const angle = Math.PI * (1 - t);
  return [CX + R * Math.cos(angle), BASE - R * Math.sin(angle)];
}
const arcTo = (t) => { const [x, y] = pointAt(t); return `M ${START_X} ${BASE} A ${R} ${R} 0 0 1 ${x.toFixed(2)} ${y.toFixed(2)}`; };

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
      const progress = Math.min(1, (time - started) / 1200);
      const eased = 1 - (1 - progress) ** 3;
      setValue(target * eased);
      if (progress < 1) frame = requestAnimationFrame(step);
      else setSettled(true);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [settled, target]);
  return settled ? target : value;
}

function ArcGraphic({ sunT, markers, label }) {
  const [sunX, sunY] = pointAt(sunT);
  const ticks = [0.25, 0.5, 0.75].map((t) => {
    const [ox, oy] = pointAt(t);
    const angle = Math.PI * (1 - t);
    return { t, x1: ox, y1: oy, x2: ox - 7 * Math.cos(angle), y2: oy + 7 * Math.sin(angle), lx: ox - 22 * Math.cos(angle), ly: oy + 22 * Math.sin(angle) + 4 };
  });
  const tickLabels = { 0.25: '6 AM', 0.5: 'Noon', 0.75: '6 PM' };
  return <svg className="day-arc-svg" viewBox="0 0 320 158" role="img" aria-label={label}>
    <line x1="6" x2="314" y1={BASE} y2={BASE} className="arc-horizon" />
    <path d={`M ${START_X} ${BASE} A ${R} ${R} 0 0 1 ${END_X} ${BASE}`} className="arc-track" />
    <path d={arcTo(sunT)} className="arc-elapsed" />
    {ticks.map((tick) => <g key={tick.t} className="arc-tick">
      <line x1={tick.x1} y1={tick.y1} x2={tick.x2} y2={tick.y2} />
      <text x={tick.lx} y={tick.ly} textAnchor="middle">{tickLabels[tick.t]}</text>
    </g>)}
    {markers.map((marker) => {
      const [x, y] = pointAt(marker.t);
      return <g key={marker.id} className={`arc-marker is-${marker.state}`}>
        <title>{`${marker.title}, ${marker.time}${marker.state === 'done' ? ' (done)' : marker.state === 'late' ? ' (overdue)' : ''}`}</title>
        <circle cx={x} cy={y} r="5.5" />
      </g>;
    })}
    <circle cx={sunX} cy={sunY} r="15" className="arc-sun-halo" />
    <circle cx={sunX} cy={sunY} r="8.5" className="arc-sun" />
  </svg>;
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
  const markers = todays.map((task) => {
    const due = new Date(task.due_at);
    return { id: task.id, title: task.title, time: formatTime(due), t: dayFraction(due), state: task.completed ? 'done' : due < now ? 'late' : 'open' };
  });
  const sunT = useRisingSun(dayFraction(now));
  const done = todays.filter((task) => task.completed).length;
  const next = todays.find((task) => !task.completed && new Date(task.due_at) >= now);
  const late = markers.filter((marker) => marker.state === 'late').length;
  const label = todays.length
    ? `Today's timeline. ${todays.length} ${todays.length === 1 ? 'task is' : 'tasks are'} due today, ${done} done. It is ${formatTime(now)}.`
    : `Today's timeline. No tasks are due today. It is ${formatTime(now)}.`;

  return <section className="day-arc" aria-label="Today at a glance">
    <ArcGraphic sunT={sunT} markers={markers} label={label} />
    <div className="day-arc-caption">
      <p className="day-arc-count"><strong>{done}</strong><span>/{todays.length}</span> done today</p>
      <p className="day-arc-next">
        {next ? <>Next: <strong>{next.title}</strong> at {formatTime(next.due_at)}</>
          : late ? <>{late} {late === 1 ? 'task' : 'tasks'} from earlier still open</>
          : todays.length ? 'Everything due today is done' : 'Nothing scheduled for today'}
      </p>
    </div>
  </section>;
}

/** Static version for the sign-in page: an example day, clearly not the user's data. */
export function DayArcIllustration() {
  const sample = [
    { id: 'a', title: 'Morning review', time: '8:30 AM', t: 8.5 / 24, state: 'done' },
    { id: 'b', title: 'Send draft', time: '11:00 AM', t: 11 / 24, state: 'done' },
    { id: 'c', title: 'Team sync', time: '2:00 PM', t: 14 / 24, state: 'open' },
    { id: 'd', title: 'Gym', time: '6:30 PM', t: 18.5 / 24, state: 'open' },
  ];
  return <div className="day-arc day-arc-illustration" aria-hidden="true"><ArcGraphic sunT={12.75 / 24} markers={sample} label="" /></div>;
}
