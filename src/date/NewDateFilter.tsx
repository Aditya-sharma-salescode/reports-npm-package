import React, { useState, useRef, useEffect } from 'react';
import dayjs, { type Dayjs } from 'dayjs';
import { getMaxDateFromCustomRange } from '../types/mdmReportsUtils';
import '../screens/MdmReportsFilter.css';

const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
const DAYS_OF_WEEK = ['S','M','T','W','T','F','S'];

interface CalendarProps {
  year: number;
  month: number;
  startDate: Date | null;
  endDate: Date | null;
  hoverDate: Date | null;
  onDayClick: (date: Date) => void;
  onDayHover: (date: Date | null) => void;
  onPrev?: () => void;
  onNext?: () => void;
  disablePrev?: boolean;
  disableNext?: boolean;
  /** Days outside [minDate, maxDate] render disabled and ignore clicks. */
  minDate?: Date | null;
  maxDate?: Date | null;
}

function isSameDay(a: Date, b: Date) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

function Calendar({ year, month, startDate, endDate, hoverDate, onDayClick, onDayHover, onPrev, onNext, disablePrev, disableNext, minDate, maxDate }: CalendarProps) {
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const firstDow = new Date(year, month, 1).getDay();
  const today = new Date();

  const cells: React.ReactNode[] = [];

  // Empty padding cells
  for (let i = 0; i < firstDow; i++) {
    cells.push(<div key={`e${i}`} className="sc-cal-day empty" />);
  }

  for (let d = 1; d <= daysInMonth; d++) {
    const date = new Date(year, month, d);
    const isStart = startDate ? isSameDay(date, startDate) : false;
    const isEnd = endDate ? isSameDay(date, endDate) : false;
    const effectiveEnd = endDate ?? (hoverDate && startDate && hoverDate >= startDate ? hoverDate : null);
    const isInRange = startDate && effectiveEnd && date > startDate && date < effectiveEnd;
    const isToday = isSameDay(date, today);

    const isOutOfBounds =
      (minDate ? date < new Date(minDate.getFullYear(), minDate.getMonth(), minDate.getDate()) : false) ||
      (maxDate ? date > new Date(maxDate.getFullYear(), maxDate.getMonth(), maxDate.getDate()) : false);

    let cls = 'sc-cal-day';
    if (isOutOfBounds) cls += ' disabled';
    if (isStart) {
      cls += ' selected-start';
      if (effectiveEnd && !isSameDay(startDate!, effectiveEnd)) cls += ' has-range-end';
    } else if (isEnd) {
      cls += ' selected-end';
      if (startDate && !isSameDay(startDate, endDate!)) cls += ' has-range-start';
    } else if (isInRange) {
      cls += ' in-range';
    }
    if (isToday) cls += ' today';

    cells.push(
      <div
        key={d}
        className={cls}
        onClick={() => { if (!isOutOfBounds) onDayClick(date); }}
        onMouseEnter={() => onDayHover(isOutOfBounds ? null : date)}
        onMouseLeave={() => onDayHover(null)}
      >
        {d}
      </div>
    );
  }

  return (
    <div className="sc-calendar">
      <div className="sc-cal-header">
        <button className="sc-cal-nav" onClick={onPrev} disabled={disablePrev}>‹</button>
        <div className="sc-cal-month-title">
          {MONTHS[month]} {year}
        </div>
        <button className="sc-cal-nav" onClick={onNext} disabled={disableNext}>›</button>
      </div>
      <div className="sc-cal-grid">
        {DAYS_OF_WEEK.map((d, i) => (
          <div key={i} className="sc-cal-dow">{d}</div>
        ))}
        {cells}
      </div>
    </div>
  );
}

interface NewDateFilterProps {
  fromDate: Dayjs;
  toDate: Dayjs;
  onFromChange: (d: Dayjs) => void;
  onToChange: (d: Dayjs) => void;
  /** Max span a custom pick may cover, e.g. "1 day" | "1 week". Inclusive. */
  dateRangeAllowed?: string;
  /** Days back from today the selectable window ends. 1 → yesterday (n-1). */
  dateOffsetDays?: number;
}

export function NewDateFilter({ fromDate, toDate, onFromChange, onToChange, dateRangeAllowed, dateOffsetDays }: NewDateFilterProps) {
  const [open, setOpen] = useState(false);
  const [activePreset, setActivePreset] = useState<string>('Custom Date Filter');
  const [hoverDate, setHoverDate] = useState<Date | null>(null);
  // The right calendar shows the end date's month and the left one the month before,
  // so a range that ends in the current month never shows the same month twice.
  const [leftYear, setLeftYear] = useState(toDate.subtract(1, 'month').year());
  const [leftMonth, setLeftMonth] = useState(toDate.subtract(1, 'month').month());
  const [rightYear, setRightYear] = useState(toDate.year());
  const [rightMonth, setRightMonth] = useState(toDate.month());
  // True after the first click of a range: the next click on either calendar sets the end.
  const [pickingEnd, setPickingEnd] = useState(false);
  const wrapperRef = useRef<HTMLDivElement>(null);

  // dateRangeAllowed caps how wide a custom selection may be, measured from the
  // chosen start date and inclusive of it — so "1 day" pins the range to a single
  // day. Absent/unparseable config leaves the picker unrestricted, exactly as before.
  const spanCap = dateRangeAllowed?.trim() || '';
  const maxToDate = spanCap && fromDate
    ? getMaxDateFromCustomRange(spanCap, fromDate.toDate())
    : null;
  const isSingleDay = Boolean(
    maxToDate && dayjs(maxToDate).isSame(fromDate, 'day')
  );

  // Latest selectable day. dateOffsetDays counts back from today, so 1 ends the
  // window at yesterday; 0/absent keeps today selectable as before. This also
  // closes the gap where future days inside the current month stayed clickable.
  const now = dayjs();
  const offsetDays = Math.max(0, Math.floor(dateOffsetDays ?? 0));
  const lastSelectable = now.subtract(offsetDays, 'day').endOf('day');

  // Disable the next arrow once it would navigate past the last selectable month.
  const disableLeftNext =
    leftYear > lastSelectable.year() ||
    (leftYear === lastSelectable.year() && leftMonth >= lastSelectable.month());
  const disableRightNext =
    rightYear > lastSelectable.year() ||
    (rightYear === lastSelectable.year() && rightMonth >= lastSelectable.month());

  function closePicker() {
    setOpen(false);
    setPickingEnd(false);
    setHoverDate(null);
  }

  function openPicker() {
    // Show the current range: its end month on the right, the month before on the left.
    setLeftYear(toDate.subtract(1, 'month').year());
    setLeftMonth(toDate.subtract(1, 'month').month());
    setRightYear(toDate.year());
    setRightMonth(toDate.month());
    setPickingEnd(false);
    setOpen(true);
  }

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (wrapperRef.current && !wrapperRef.current.contains(e.target as Node)) {
        closePicker();
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // Escape closes the picker, as it does any popup.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closePicker();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);

  function prevMonth() {
    if (leftMonth === 0) { setLeftMonth(11); setLeftYear(y => y - 1); }
    else setLeftMonth(m => m - 1);
  }

  function nextMonth() {
    if (leftMonth === 11) { setLeftMonth(0); setLeftYear(y => y + 1); }
    else setLeftMonth(m => m + 1);
  }

  function prevRightMonth() {
    if (rightMonth === 0) { setRightMonth(11); setRightYear(y => y - 1); }
    else setRightMonth(m => m - 1);
  }

  function nextRightMonth() {
    if (rightMonth === 11) { setRightMonth(0); setRightYear(y => y + 1); }
    else setRightMonth(m => m + 1);
  }

  // One selection across both calendars: the first click sets the start, the second
  // sets the end (an earlier day swaps the two) and closes the picker. A configured
  // span cap limits the end; with a one-day cap a single click picks the day.
  function handleDayClick(date: Date) {
    const d = dayjs(date);
    if (d.isAfter(lastSelectable, 'day')) return;
    setActivePreset('Custom Date Filter');

    if (isSingleDay) {
      onFromChange(d.startOf('day'));
      onToChange(d.endOf('day'));
      closePicker();
      return;
    }

    if (!pickingEnd) {
      onFromChange(d.startOf('day'));
      onToChange(d.endOf('day'));
      setPickingEnd(true);
      return;
    }

    let start = fromDate;
    let end = d;
    if (d.isBefore(fromDate, 'day')) {
      start = d;
      end = fromDate;
    }
    if (spanCap) {
      const cap = getMaxDateFromCustomRange(spanCap, start.toDate());
      if (cap && end.isAfter(dayjs(cap), 'day')) end = dayjs(cap);
    }
    onFromChange(start.startOf('day'));
    onToChange(end.endOf('day'));
    closePicker();
  }

  function applyPreset(label: string, from: Dayjs, to: Dayjs) {
    setActivePreset(label);
    onFromChange(from);
    onToChange(to);
    setLeftYear(from.year());
    setLeftMonth(from.month());
    setRightYear(to.year());
    setRightMonth(to.month());
  }

  // Presets end at the last selectable day, not today, so an offset config
  // can't be bypassed by clicking one.
  const presets = [
    { label: 'Last 7 days', from: lastSelectable.subtract(6, 'day').startOf('day'), to: lastSelectable },
    { label: 'Last 3 months', from: lastSelectable.subtract(3, 'month').startOf('day'), to: lastSelectable },
    { label: 'Custom Date Filter', from: fromDate, to: toDate },
  ];

  // While the end is being picked under a span cap, days past the cap (and before
  // the start) are disabled so the user can see what is allowed.
  const pickMin = pickingEnd && spanCap ? fromDate.toDate() : null;
  const pickMax =
    pickingEnd && maxToDate && dayjs(maxToDate).isBefore(lastSelectable, 'day')
      ? maxToDate
      : lastSelectable.toDate();

  const displayText = isSingleDay
    ? fromDate.format('DD MMM YYYY')
    : `${fromDate.format('DD MMM YYYY')} - ${toDate.format('DD MMM YYYY')}`;

  return (
    <div className="sc-date-range-wrapper" ref={wrapperRef}>
      <button
        className={`sc-date-range-btn${open ? ' open' : ''}`}
        onClick={() => (open ? closePicker() : openPicker())}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <span className="sc-date-range-value">{displayText}</span>
      </button>

      {open && (
        <div className="sc-datepicker-popup">
          <div className="sc-datepicker-presets">
            {/* Last 7 days / Last 3 months would exceed a configured span cap. */}
            {(spanCap ? presets.filter(p => p.label === 'Custom Date Filter') : presets).map(p => (
              <div
                key={p.label}
                className={`sc-preset-item${activePreset === p.label ? ' active' : ''}`}
                onClick={() => {
                  if (p.label !== 'Custom Date Filter') {
                    applyPreset(p.label, p.from, p.to);
                    closePicker();
                  } else {
                    applyPreset('Custom Date Filter', lastSelectable.startOf('day'), lastSelectable);
                    setPickingEnd(false);
                  }
                }}
              >
                {p.label}
              </div>
            ))}
          </div>

          <div className="sc-datepicker-body">
            <div className="sc-datepicker-calendars">
              <Calendar
                year={leftYear}
                month={leftMonth}
                startDate={fromDate.toDate()}
                endDate={pickingEnd ? null : toDate.toDate()}
                hoverDate={hoverDate}
                onDayClick={handleDayClick}
                onDayHover={setHoverDate}
                onPrev={prevMonth}
                onNext={nextMonth}
                disableNext={disableLeftNext}
                minDate={pickMin}
                maxDate={pickMax}
              />
              {!isSingleDay && (
                <Calendar
                  year={rightYear}
                  month={rightMonth}
                  startDate={fromDate.toDate()}
                  endDate={pickingEnd ? null : toDate.toDate()}
                  hoverDate={hoverDate}
                  onDayClick={handleDayClick}
                  onDayHover={setHoverDate}
                  onPrev={prevRightMonth}
                  onNext={nextRightMonth}
                  disableNext={disableRightNext}
                  minDate={pickMin}
                  maxDate={pickMax}
                />
              )}
            </div>
            <div className="sc-datepicker-hint">
              {isSingleDay ? 'Pick a day' : pickingEnd ? 'Now pick the end date' : 'Pick the start date, then the end date'}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
