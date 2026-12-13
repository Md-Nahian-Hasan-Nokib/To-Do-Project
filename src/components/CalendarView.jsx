import { useState } from 'react';
import { CalendarX2, ChevronLeft, ChevronRight, GripVertical } from 'lucide-react';
import { formatTime, localDateKey } from '../lib/taskUtils';
import { TaskCheck } from './TaskRow';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

function useDropTarget(onMoveTask) {
  const [overKey, setOverKey] = useState(null);
  const bind = (key) => ({
    onDragOver: (event) => { event.preventDefault(); if (overKey !== key) setOverKey(key); },
    onDragLeave: (event) => { if (!event.currentTarget.contains(event.relatedTarget)) setOverKey((current) => (current === key ? null : current)); },
    onDrop: (event) => { event.preventDefault(); setOverKey(null); void onMoveTask(event.dataTransfer.getData('text/plain'), key); },
  });
  return { overKey, bind };
}

/** Buttons that move a task a day earlier or later: the keyboard and touch alternative to dragging. */
function MoveButtons({ task, dayKey, onMoveTask }) {
  const shifted = (amount) => { const date = new Date(`${dayKey}T12:00:00`); date.setDate(date.getDate() + amount); return localDateKey(date); };
  return <span className="calendar-move">
    <button type="button" className="icon-button" aria-label={`Move “${task.title}” to the day before`} title="Day before" onClick={() => onMoveTask(task.id, shifted(-1))}><ChevronLeft size={14} aria-hidden="true" /></button>
    <button type="button" className="icon-button" aria-label={`Move “${task.title}” to the day after`} title="Day after" onClick={() => onMoveTask(task.id, shifted(1))}><ChevronRight size={14} aria-hidden="true" /></button>
  </span>;
}

const dragProps = (task) => ({ draggable: true, onDragStart: (event) => { event.dataTransfer.setData('text/plain', task.id); event.dataTransfer.effectAllowed = 'move'; } });

export default function CalendarView({ mode, calendarMonth, calendarCells, weekDays, tasksByDay, selectedDay, onSelectDay, onChangeMonth, onShiftWeek, onShowToday, onMoveTask, onToggle, unscheduledCount, onShowList, now }) {
  const { overKey, bind } = useDropTarget(onMoveTask);
  const todayKey = localDateKey(now);
  const selectedDate = new Date(`${selectedDay}T12:00:00`);
  const selectedTasks = tasksByDay.get(selectedDay) || [];
  const monthTitle = calendarMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const weekTitle = weekDays.length ? `${weekDays[0].toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} – ${weekDays[6].toLocaleDateString(undefined, { month: weekDays[0].getMonth() === weekDays[6].getMonth() ? undefined : 'short', day: 'numeric', year: 'numeric' })}` : '';
  const isWeek = mode === 'week';
  const shift = (amount) => (isWeek ? onShiftWeek(amount) : onChangeMonth(amount));

  return <section className={`calendar calendar-${mode}`} aria-label={isWeek ? 'Week planner' : 'Task calendar'}>
    <header className="calendar-head">
      <div className="calendar-nav-group">
        <button type="button" className="icon-button" aria-label={isWeek ? 'Previous week' : 'Previous month'} onClick={() => shift(-1)}><ChevronLeft size={18} aria-hidden="true" /></button>
        <button type="button" className="icon-button" aria-label={isWeek ? 'Next week' : 'Next month'} onClick={() => shift(1)}><ChevronRight size={18} aria-hidden="true" /></button>
        <h3 aria-live="polite">{isWeek ? weekTitle : monthTitle}</h3>
      </div>
      <div className="calendar-head-actions">
        <p className="calendar-hint">Drag a task onto a day, or use its arrows, to reschedule it</p>
        <button type="button" className="button button-quiet button-sm" onClick={onShowToday}>Today</button>
      </div>
    </header>

    {isWeek ? <div className="week-board">
      {weekDays.map((date) => {
        const key = localDateKey(date);
        const dayTasks = tasksByDay.get(key) || [];
        return <section key={key} className={`week-col ${key === selectedDay ? 'is-selected' : ''} ${key === todayKey ? 'is-today' : ''} ${overKey === key ? 'is-drop' : ''}`} {...bind(key)} aria-label={date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}>
          <button type="button" className="week-col-head" onClick={() => onSelectDay(key)} aria-pressed={key === selectedDay}>
            <span>{date.toLocaleDateString(undefined, { weekday: 'short' })}</span>
            <strong>{date.getDate()}</strong>
          </button>
          <div className="week-col-body">
            {dayTasks.map((task) => <div className={`week-card ${task.completed ? 'is-complete' : ''} priority-${task.priority || 'normal'}`} key={task.id} {...dragProps(task)} title="Drag to another day to reschedule">
              <TaskCheck task={task} onToggle={onToggle} size="sm" />
              <div><span className="week-card-title">{task.title}</span><time dateTime={task.due_at}>{formatTime(task.due_at)}</time></div>
              <MoveButtons task={task} dayKey={key} onMoveTask={onMoveTask} />
            </div>)}
            {!dayTasks.length && <span className="week-col-empty" aria-hidden="true" />}
          </div>
        </section>;
      })}
    </div> : <div className="month-layout">
      <div className="month-grid" role="group" aria-label={monthTitle}>
        {WEEKDAYS.map((day) => <span className="month-weekday" key={day} aria-hidden="true">{day}</span>)}
        {calendarCells.map((day, index) => {
          if (!day) return <span className="month-blank" key={`blank-${index}`} aria-hidden="true" />;
          const date = new Date(calendarMonth.getFullYear(), calendarMonth.getMonth(), day);
          const key = localDateKey(date);
          const dayTasks = tasksByDay.get(key) || [];
          const count = dayTasks.length;
          const open = dayTasks.filter((task) => !task.completed).length;
          return <button key={key} type="button"
            aria-label={`${date.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })}${count ? `, ${count} ${count === 1 ? 'task' : 'tasks'}` : ''}`}
            aria-pressed={key === selectedDay}
            className={`month-day ${key === selectedDay ? 'is-selected' : ''} ${key === todayKey ? 'is-today' : ''} ${overKey === key ? 'is-drop' : ''} ${count ? 'has-tasks' : ''}`}
            onClick={() => onSelectDay(key)} {...bind(key)}>
            <span className="month-day-num">{day}</span>
            {count > 0 && <span className="month-day-tasks" aria-hidden="true">
              {dayTasks.slice(0, 2).map((task) => <span key={task.id} className={`month-day-task ${task.completed ? 'is-complete' : ''}`}>{task.title}</span>)}
              {count > 2 && <span className="month-day-more">+{count - 2} more</span>}
            </span>}
            {count > 0 && <span className="month-day-dot" aria-hidden="true" data-open={open > 0} />}
          </button>;
        })}
      </div>

      <aside className="agenda" aria-label="Selected day">
        <header className="agenda-head">
          <h3>{selectedDay === todayKey ? 'Today' : selectedDate.toLocaleDateString(undefined, { weekday: 'long' })}</h3>
          <p>{selectedDate.toLocaleDateString(undefined, { month: 'long', day: 'numeric', year: 'numeric' })}</p>
        </header>
        {selectedTasks.length ? <ul className="agenda-list">
          {selectedTasks.map((task) => <li className={`agenda-item ${task.completed ? 'is-complete' : ''}`} key={task.id} {...dragProps(task)}>
            <GripVertical size={14} className="agenda-grip" aria-hidden="true" />
            <TaskCheck task={task} onToggle={onToggle} size="sm" />
            <span className="agenda-title">{task.title}</span>
            <time dateTime={task.due_at}>{formatTime(task.due_at)}</time>
            <MoveButtons task={task} dayKey={selectedDay} onMoveTask={onMoveTask} />
          </li>)}
        </ul> : <div className="agenda-empty"><CalendarX2 size={20} aria-hidden="true" /><p>No tasks scheduled for this day.</p></div>}
      </aside>
    </div>}

    {unscheduledCount > 0 && <button className="calendar-unscheduled" type="button" onClick={onShowList}>
      <span>{unscheduledCount} {unscheduledCount === 1 ? 'task has' : 'tasks have'} no due date and {unscheduledCount === 1 ? 'isn’t' : 'aren’t'} shown here</span>
      <span className="calendar-unscheduled-link">Open list <ChevronRight size={14} aria-hidden="true" /></span>
    </button>}
  </section>;
}
