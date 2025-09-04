import React, { useMemo, useState, useEffect } from "react";

/**
 * Planificador inteligente de estudio
 *
 * Interfaz en una sola página (SPA) hecha en React + Tailwind.
 *
 * Qué hace:
 * - Permite ingresar ramos/asignaturas, horario de clases y evaluaciones.
 * - Estima un cronograma semanal óptimo de estudio en bloques, priorizando:
 *    urgencia (fecha próxima), dificultad, peso de la evaluación y carga del ramo.
 * - Evita choques con clases; respeta ventanas horarias y límites diarios.
 * - Aplica distribución (spaced practice) y evita sobrecarga continua.
 * - Guarda datos en localStorage.
 * - Exporta el horario de estudio a formato .ics (calendario) para Google/Apple/Outlook.
 *
 * NOTA: Esta demo usa únicamente React + Tailwind para que funcione en el visor.
 */

// Utilidades de tiempo
const DAYS = ["Lun", "Mar", "Mié", "Jue", "Vie", "Sáb", "Dom"];
const FULL_DAYS = [
  "Lunes",
  "Martes",
  "Miércoles",
  "Jueves",
  "Viernes",
  "Sábado",
  "Domingo",
];

function hmToMinutes(hhmm) {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}
function minutesToHM(min) {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

// Persistencia simple
const load = (k, def) => {
  try {
    const v = localStorage.getItem(k);
    return v ? JSON.parse(v) : def;
  } catch {
    return def;
  }
};
const save = (k, v) => localStorage.setItem(k, JSON.stringify(v));

// Datos de ejemplo para arrancar
const example = {
  preferences: {
    startDay: "08:00",
    endDay: "21:00",
    blockMinutes: 60,
    breakMinutes: 10,
    maxDailyStudy: 300, // 5h
    studyHorizonDays: 21, // mirar 3 semanas por delante
  },
  courses: [
    { id: "MAT101", name: "Cálculo I", difficulty: 4, credits: 6, baseWeeklyReview: 120 },
    { id: "FIS110", name: "Física", difficulty: 3, credits: 5, baseWeeklyReview: 90 },
    { id: "HUM200", name: "Historia", difficulty: 2, credits: 3, baseWeeklyReview: 60 },
  ],
  classes: [
    // day: 0=Lunes ... 6=Domingo
    { courseId: "MAT101", day: 0, start: "09:00", end: "10:30" },
    { courseId: "MAT101", day: 2, start: "09:00", end: "10:30" },
    { courseId: "FIS110", day: 1, start: "11:00", end: "12:30" },
    { courseId: "FIS110", day: 3, start: "11:00", end: "12:30" },
    { courseId: "HUM200", day: 4, start: "10:00", end: "11:30" },
  ],
  evaluations: [
    // Use fechas reales ISO (YYYY-MM-DD)
    { id: 1, courseId: "MAT101", title: "Control 1", date: addDaysISO(todayISO(), 8) + "T10:00", weight: 0.25, estimatedPrepMin: 240, type: "Prueba" },
    { id: 2, courseId: "FIS110", title: "Laboratorio 1", date: addDaysISO(todayISO(), 5) + "T12:00", weight: 0.15, estimatedPrepMin: 180, type: "Lab" },
    { id: 3, courseId: "HUM200", title: "Ensayo", date: addDaysISO(todayISO(), 12) + "T09:00", weight: 0.20, estimatedPrepMin: 150, type: "Entrega" },
  ],
};

// Fecha utilidades
function todayISO() {
  const now = new Date();
  // Alinear al huso de Chile si fuese necesario (America/Santiago). El visor usa local time.
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}
function addDaysISO(isoDate, n) {
  const d = new Date(isoDate + "T00:00");
  d.setDate(d.getDate() + n);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const da = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${da}`;
}
function startOfWeek(date) {
  const d = new Date(date);
  const dow = (d.getDay() + 6) % 7; // lunes=0
  d.setDate(d.getDate() - dow);
  d.setHours(0, 0, 0, 0);
  return d;
}

// Algoritmo de planificación
/**
 * Genera bloques de estudio para la semana visible.
 * Heurística de prioridad = (dificultad_normalizada * peso_evaluación * urgencia) + repaso_base
 * - Urgencia ~ 1/(días_restantes+1), con refuerzo fuerte los últimos 7 días.
 * - Reparte las horas estimadas de cada evaluación en varios días (spaced practice).
 */
function planWeek({ preferences, courses, classes, evaluations }, weekStartDate) {
  const start = startOfWeek(weekStartDate);
  const weekDays = Array.from({ length: 7 }, (_, i) => new Date(start.getTime() + i * 86400000));

  // Construir ventanas disponibles por día (minutos desde 00:00)
  const dayWindows = weekDays.map(() => [{
    start: hmToMinutes(preferences.startDay),
    end: hmToMinutes(preferences.endDay),
  }]);

  // Bloquear clases
  for (const cls of classes) {
    const dayIdx = cls.day; // 0..6
    const cStart = hmToMinutes(cls.start);
    const cEnd = hmToMinutes(cls.end);
    if (!dayWindows[dayIdx]) continue;
    dayWindows[dayIdx] = subtractWindow(dayWindows[dayIdx], { start: cStart, end: cEnd });
  }

  // Parámetros
  const BLOCK = preferences.blockMinutes;
  const BREAK = preferences.breakMinutes;
  const MAX_DAILY = preferences.maxDailyStudy;
  const HORIZON = preferences.studyHorizonDays;

  // Preparar prioridades por evaluación cercana
  const now = new Date();
  const tasks = [];
  const courseMap = Object.fromEntries(courses.map((c) => [c.id, c]));

  for (const ev of evaluations) {
    const evDate = new Date(ev.date);
    const daysTo = Math.ceil((evDate - now) / 86400000);
    if (daysTo < 0 || daysTo > HORIZON) continue; // fuera de horizonte

    const course = courseMap[ev.courseId];
    const difficulty = course?.difficulty ?? 3;
    const diffNorm = 0.5 + (difficulty - 1) / 8; // ~0.5..1

    // Urgencia: refuerzo si <=7 días
    const urgency = daysTo <= 7 ? 1.5 / Math.max(daysTo, 1) : 1 / (daysTo + 1);

    const basePriority = diffNorm * (ev.weight || 0.2) * urgency;

    // Dividir la preparación estimada en bloques de tamaño BLOCK
    let remaining = Math.max(ev.estimatedPrepMin || 120, BLOCK);
    const chunk = Math.max(BLOCK, Math.round(BLOCK * 1));

    while (remaining > 0) {
      tasks.push({
        kind: "eval",
        courseId: ev.courseId,
        ev,
        priority: basePriority,
        minutes: Math.min(chunk, remaining),
        spread: true, // preferir días distintos
      });
      remaining -= chunk;
    }
  }

  // Tareas de repaso base semanal por ramo (si no hay eval cercana, igual repasa)
  for (const c of courses) {
    const base = c.baseWeeklyReview || Math.ceil((c.credits || 4) * 10);
    if (base > 0) {
      let left = base;
      const p = 0.2 + (c.difficulty - 1) * 0.05; // prioridad baja pero no cero
      while (left > 0) {
        tasks.push({ kind: "review", courseId: c.id, priority: p, minutes: Math.min(BLOCK, left), spread: true });
        left -= BLOCK;
      }
    }
  }

  // Ordenar por prioridad (desc) y luego por curso para mezclar
  tasks.sort((a, b) => b.priority - a.priority);

  // Asignación greedy con límites por día
  const schedule = [];
  const dailyUsed = Array(7).fill(0);
  const lastDayByCourse = {}; // para espaciar

  for (const t of tasks) {
    // Intentar colocar en el mejor día disponible de la semana
    let best = null;
    for (let day = 0; day < 7; day++) {
      if (dailyUsed[day] + t.minutes > MAX_DAILY) continue;

      // Evitar poner el mismo ramo en días consecutivos si spread
      if (t.spread && lastDayByCourse[t.courseId] === day) continue;

      const slot = findSlot(dayWindows[day], t.minutes, BREAK);
      if (!slot) continue;

      // Puntaje: preferir días más cercanos a hoy para urgentes, pero distribuir
      const dayScore = 1 - day * 0.05 + t.priority * 0.3;
      if (!best || dayScore > best.score) best = { day, slot, score: dayScore };
    }

    if (best) {
      // Reservar
      const { day, slot } = best;
      schedule.push({
        day,
        start: slot.start,
        end: slot.start + t.minutes,
        courseId: t.courseId,
        label: t.kind === "eval" ? `${courseMap[t.courseId]?.name || t.courseId} — Prep ${t.ev.title}` : `${courseMap[t.courseId]?.name || t.courseId} — Repaso`,
      });
      dailyUsed[day] += t.minutes;
      lastDayByCourse[t.courseId] = day;
      // Actualizar ventanas (consumir + break)
      dayWindows[day] = subtractWindow(dayWindows[day], { start: slot.start, end: slot.start + t.minutes + BREAK });
    }
  }

  return schedule;
}

function subtractWindow(windows, block) {
  // Resta [start,end) de una lista de ventanas disponibles, retornando nuevas ventanas.
  const out = [];
  for (const w of windows) {
    if (block.end <= w.start || block.start >= w.end) {
      // no overlap
      out.push(w);
    } else {
      if (block.start > w.start) out.push({ start: w.start, end: block.start });
      if (block.end < w.end) out.push({ start: block.end, end: w.end });
    }
  }
  // normalizar (ordenar y merge simples)
  out.sort((a, b) => a.start - b.start);
  const merged = [];
  for (const w of out) {
    if (!merged.length || merged[merged.length - 1].end < w.start) merged.push({ ...w });
    else merged[merged.length - 1].end = Math.max(merged[merged.length - 1].end, w.end);
  }
  return merged;
}
function findSlot(windows, minutes, breakMin) {
  for (const w of windows) {
    if (w.end - w.start >= minutes) {
      return { start: w.start, end: w.start + minutes };
    }
  }
  return null;
}

// Export .ics
function exportICS(schedule, weekStartDate) {
  const dtstamp = new Date().toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";
  const weekStart = startOfWeek(weekStartDate);
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//AI Study Planner//ES",
  ];
  for (const b of schedule) {
    const dayDate = new Date(weekStart.getTime() + b.day * 86400000);
    const dateStr = `${dayDate.getFullYear()}-${String(dayDate.getMonth() + 1).padStart(2, "0")}-${String(dayDate.getDate()).padStart(2, "0")}`;
    const dtStart = new Date(`${dateStr}T${minutesToHM(b.start)}:00`);
    const dtEnd = new Date(`${dateStr}T${minutesToHM(b.end)}:00`);
    const fmt = (d) => d.toISOString().replace(/[-:]/g, "").split(".")[0] + "Z";

    lines.push(
      "BEGIN:VEVENT",
      `UID:${crypto.randomUUID?.() || Math.random().toString(36).slice(2)}@aiplanner`,
      `DTSTAMP:${dtstamp}`,
      `DTSTART:${fmt(dtStart)}`,
      `DTEND:${fmt(dtEnd)}`,
      `SUMMARY:${b.label}`,
      "END:VEVENT"
    );
  }
  lines.push("END:VCALENDAR");
  const blob = new Blob([lines.join("\n")], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "plan_estudio_semana.ics";
  a.click();
  URL.revokeObjectURL(url);
}

// UI Helpers
function Section({ title, children, actions }) {
  return (
    <div className="rounded-2xl bg-white shadow p-4 md:p-6 border border-gray-100">
      <div className="flex items-center justify-between mb-3">
        <h2 className="text-lg md:text-xl font-semibold">{title}</h2>
        <div className="flex gap-2">{actions}</div>
      </div>
      {children}
    </div>
  );
}

function SmallButton({ children, onClick, title }) {
  return (
    <button
      onClick={onClick}
      title={title}
      className="px-3 py-1.5 rounded-xl bg-gray-100 hover:bg-gray-200 text-sm"
    >
      {children}
    </button>
  );
}

function Tag({ children }) {
  return <span className="px-2 py-0.5 rounded-full bg-gray-100 text-xs">{children}</span>;
}

// Componente principal
export default function StudyPlannerApp() {
  const [preferences, setPreferences] = useState(load("prefs", example.preferences));
  const [courses, setCourses] = useState(load("courses", example.courses));
  const [classes, setClasses] = useState(load("classes", example.classes));
  const [evaluations, setEvaluations] = useState(load("evaluations", example.evaluations));
  const [weekStart, setWeekStart] = useState(startOfWeek(new Date()));

  useEffect(() => save("prefs", preferences), [preferences]);
  useEffect(() => save("courses", courses), [courses]);
  useEffect(() => save("classes", classes), [classes]);
  useEffect(() => save("evaluations", evaluations), [evaluations]);

  const schedule = useMemo(() => planWeek({ preferences, courses, classes, evaluations }, weekStart), [preferences, courses, classes, evaluations, weekStart]);

  return (
    <div className="min-h-screen bg-gray-50 text-gray-900">
      <div className="max-w-7xl mx-auto p-4 md:p-6 space-y-6">
        <header className="flex flex-col md:flex-row md:items-center md:justify-between gap-3">
          <h1 className="text-2xl md:text-3xl font-bold tracking-tight">Planificador inteligente de estudio</h1>
          <div className="flex items-center gap-2">
            <SmallButton onClick={() => setWeekStart(addDays(weekStart, -7))}>← Semana anterior</SmallButton>
            <SmallButton onClick={() => setWeekStart(startOfWeek(new Date()))}>Esta semana</SmallButton>
            <SmallButton onClick={() => setWeekStart(addDays(weekStart, 7))}>Semana siguiente →</SmallButton>
            <SmallButton onClick={() => exportICS(schedule, weekStart)} title="Exportar calendario .ics">Exportar .ics</SmallButton>
          </div>
        </header>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          {/* Columna izquierda: entradas */}
          <div className="space-y-6 lg:col-span-1">
            <Section title="Preferencias" actions={<SmallButton onClick={() => setPreferences(example.preferences)}>Ejemplo</SmallButton>}>
              <div className="grid grid-cols-2 gap-3 text-sm">
                <LabeledInput label="Inicio del día" type="time" value={preferences.startDay} onChange={(v) => setPreferences({ ...preferences, startDay: v })} />
                <LabeledInput label="Fin del día" type="time" value={preferences.endDay} onChange={(v) => setPreferences({ ...preferences, endDay: v })} />
                <LabeledInput label="Tamaño de bloque (min)" type="number" value={preferences.blockMinutes} onChange={(v) => setPreferences({ ...preferences, blockMinutes: +v })} />
                <LabeledInput label="Descanso entre bloques (min)" type="number" value={preferences.breakMinutes} onChange={(v) => setPreferences({ ...preferences, breakMinutes: +v })} />
                <LabeledInput label="Máx. estudio por día (min)" type="number" value={preferences.maxDailyStudy} onChange={(v) => setPreferences({ ...preferences, maxDailyStudy: +v })} />
                <LabeledInput label="Horizonte (días)" type="number" value={preferences.studyHorizonDays} onChange={(v) => setPreferences({ ...preferences, studyHorizonDays: +v })} />
              </div>
            </Section>

            <Section title="Ramos" actions={<SmallButton onClick={() => setCourses([...courses, { id: randomId(), name: "Nuevo ramo", difficulty: 3, credits: 4, baseWeeklyReview: 60 }])}>Añadir</SmallButton>}>
              <div className="space-y-3">
                {courses.map((c, i) => (
                  <div key={c.id} className="flex items-center gap-2 p-2 rounded-xl border">
                    <input className="flex-1 px-2 py-1 rounded-md bg-gray-50" value={c.name} onChange={(e) => updateCourse(i, { name: e.target.value })} />
                    <Tag>Dif</Tag>
                    <input type="number" min={1} max={5} className="w-16 px-2 py-1 rounded-md bg-gray-50" value={c.difficulty} onChange={(e) => updateCourse(i, { difficulty: +e.target.value })} />
                    <Tag>Créditos</Tag>
                    <input type="number" min={1} className="w-20 px-2 py-1 rounded-md bg-gray-50" value={c.credits} onChange={(e) => updateCourse(i, { credits: +e.target.value })} />
                    <Tag>Repaso (min/sem)</Tag>
                    <input type="number" min={0} className="w-24 px-2 py-1 rounded-md bg-gray-50" value={c.baseWeeklyReview} onChange={(e) => updateCourse(i, { baseWeeklyReview: +e.target.value })} />
                    <SmallButton onClick={() => removeCourse(i)}>✕</SmallButton>
                  </div>
                ))}
              </div>
            </Section>

            <Section title="Clases" actions={<SmallButton onClick={() => setClasses([...classes, { courseId: courses[0]?.id || "", day: 0, start: "10:00", end: "11:00" }])}>Añadir</SmallButton>}>
              <div className="space-y-3">
                {classes.map((cl, i) => (
                  <div key={i} className="grid grid-cols-7 gap-2 items-center p-2 rounded-xl border text-sm">
                    <select className="col-span-2 px-2 py-1 rounded-md bg-gray-50" value={cl.courseId} onChange={(e) => updateClass(i, { courseId: e.target.value })}>
                      {courses.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                    <select className="px-2 py-1 rounded-md bg-gray-50" value={cl.day} onChange={(e) => updateClass(i, { day: +e.target.value })}>
                      {FULL_DAYS.map((d, idx) => (
                        <option key={d} value={idx}>{d}</option>
                      ))}
                    </select>
                    <input type="time" className="px-2 py-1 rounded-md bg-gray-50" value={cl.start} onChange={(e) => updateClass(i, { start: e.target.value })} />
                    <span className="text-center">→</span>
                    <input type="time" className="px-2 py-1 rounded-md bg-gray-50" value={cl.end} onChange={(e) => updateClass(i, { end: e.target.value })} />
                    <SmallButton onClick={() => removeClass(i)}>✕</SmallButton>
                  </div>
                ))}
              </div>
            </Section>

            <Section title="Evaluaciones" actions={<SmallButton onClick={() => setEvaluations([...evaluations, { id: randomId(), courseId: courses[0]?.id || "", title: "Nueva evaluación", date: todayISO() + "T09:00", weight: 0.2, estimatedPrepMin: 120, type: "Prueba" }])}>Añadir</SmallButton>}>
              <div className="space-y-3">
                {evaluations.map((ev, i) => (
                  <div key={ev.id} className="grid grid-cols-9 gap-2 items-center p-2 rounded-xl border text-sm">
                    <select className="col-span-2 px-2 py-1 rounded-md bg-gray-50" value={ev.courseId} onChange={(e) => updateEval(i, { courseId: e.target.value })}>
                      {courses.map((c) => (
                        <option key={c.id} value={c.id}>{c.name}</option>
                      ))}
                    </select>
                    <input className="col-span-2 px-2 py-1 rounded-md bg-gray-50" value={ev.title} onChange={(e) => updateEval(i, { title: e.target.value })} />
                    <input type="datetime-local" className="px-2 py-1 rounded-md bg-gray-50" value={ev.date} onChange={(e) => updateEval(i, { date: e.target.value })} />
                    <LabeledInput small label="Peso" type="number" value={ev.weight} onChange={(v) => updateEval(i, { weight: +v })} />
                    <LabeledInput small label="Prep (min)" type="number" value={ev.estimatedPrepMin} onChange={(v) => updateEval(i, { estimatedPrepMin: +v })} />
                    <input className="px-2 py-1 rounded-md bg-gray-50" value={ev.type} onChange={(e) => updateEval(i, { type: e.target.value })} />
                    <SmallButton onClick={() => removeEval(i)}>✕</SmallButton>
                  </div>
                ))}
              </div>
            </Section>
          </div>

          {/* Columna derecha: calendario y resumen */}
          <div className="space-y-6 lg:col-span-2">
            <Section title="Calendario semanal (propuesta inteligente)" actions={<>
              <SmallButton onClick={() => forceRecompute()}>Recalcular</SmallButton>
              <SmallButton onClick={() => clearAll()}>Limpiar todo</SmallButton>
            </>}>
              <WeekCalendar schedule={schedule} weekStart={weekStart} preferences={preferences} />
              <div className="mt-4 text-sm text-gray-600 leading-relaxed">
                <p>
                  La propuesta prioriza evaluaciones próximas y ramos más difíciles, distribuye el estudio en
                  varios días (spaced practice), y respeta tus límites diarios y clases. Ajusta preferencias y datos de tus
                  ramos para refinar el plan.
                </p>
              </div>
            </Section>

            <Section title="Resumen por día">
              <DailyList schedule={schedule} />
            </Section>
          </div>
        </div>
      </div>
    </div>
  );

  // Helpers de mutación (definidos dentro para tener acceso a estado)
  function updateCourse(i, patch) {
    setCourses((prev) => prev.map((c, idx) => (idx === i ? { ...c, ...patch } : c)));
  }
  function removeCourse(i) {
    const id = courses[i].id;
    setCourses((prev) => prev.filter((_, idx) => idx !== i));
    setClasses((prev) => prev.filter((cl) => cl.courseId !== id));
    setEvaluations((prev) => prev.filter((ev) => ev.courseId !== id));
  }

  function updateClass(i, patch) {
    setClasses((prev) => prev.map((c, idx) => (idx === i ? { ...c, ...patch } : c)));
  }
  function removeClass(i) {
    setClasses((prev) => prev.filter((_, idx) => idx !== i));
  }

  function updateEval(i, patch) {
    setEvaluations((prev) => prev.map((e, idx) => (idx === i ? { ...e, ...patch } : e)));
  }
  function removeEval(i) {
    setEvaluations((prev) => prev.filter((_, idx) => idx !== i));
  }

  function clearAll() {
    if (!window.confirm("¿Borrar todos los datos y volver al ejemplo?")) return;
    setPreferences(example.preferences);
    setCourses(example.courses);
    setClasses(example.classes);
    setEvaluations(example.evaluations);
    setWeekStart(startOfWeek(new Date()));
  }
  function forceRecompute() {
    // Trigger al modificar una copia mínima
    setPreferences((p) => ({ ...p }));
  }
}

function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}
function randomId() {
  return Math.random().toString(36).slice(2, 10);
}

function LabeledInput({ label, value, onChange, type = "text", small }) {
  return (
    <label className={`flex flex-col gap-1 ${small ? "text-xs" : "text-sm"}`}>
      <span className="text-gray-600">{label}</span>
      <input
        type={type}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="px-2 py-1 rounded-md bg-gray-50"
      />
    </label>
  );
}

function DailyList({ schedule }) {
  const byDay = useMemo(() => {
    const map = Array.from({ length: 7 }, () => []);
    for (const b of schedule) map[b.day].push(b);
    for (const arr of map) arr.sort((a, b) => a.start - b.start);
    return map;
  }, [schedule]);

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      {byDay.map((arr, day) => (
        <div key={day} className="p-3 rounded-xl border bg-white">
          <div className="flex items-center justify-between mb-2">
            <h3 className="font-semibold">{FULL_DAYS[day]}</h3>
            <Tag>{arr.length} bloques</Tag>
          </div>
          <ul className="space-y-2 text-sm">
            {arr.length === 0 && <li className="text-gray-500">— Sin bloques —</li>}
            {arr.map((b, i) => (
              <li key={i} className="flex items-center justify-between">
                <span>{minutesToHM(b.start)}–{minutesToHM(b.end)}</span>
                <span className="truncate max-w-[60%]">{b.label}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function WeekCalendar({ schedule, weekStart, preferences }) {
  const hours = [];
  const startMin = hmToMinutes(preferences.startDay);
  const endMin = hmToMinutes(preferences.endDay);
  for (let m = startMin; m <= endMin; m += 60) hours.push(m);

  // Agrupar bloques por día
  const byDay = Array.from({ length: 7 }, () => []);
  for (const b of schedule) byDay[b.day].push(b);

  return (
    <div className="overflow-x-auto">
      <div className="min-w-[900px] grid" style={{ gridTemplateColumns: `100px repeat(7, 1fr)` }}>
        {/* Header */}
        <div></div>
        {DAYS.map((d, i) => (
          <div key={i} className="p-2 text-center font-semibold">{d}</div>
        ))}

        {/* Grid + horas */}
        {hours.map((m, row) => (
          <React.Fragment key={row}>
            <div className="p-1 text-right text-xs text-gray-500 border-t">{minutesToHM(m)}</div>
            {Array.from({ length: 7 }, (_, day) => (
              <div key={day + ":" + row} className="relative border-t border-l h-16 bg-white">
                {byDay[day]
                  .filter((b) => Math.floor(b.start / 60) === Math.floor(m / 60))
                  .map((b, i) => (
                    <div
                      key={i}
                      className="absolute left-1 right-1 rounded-lg shadow-sm text-xs p-2 bg-indigo-50 border border-indigo-200 overflow-hidden"
                      style={{ top: `${((b.start % 60) / 60) * 100}%`, height: `${((b.end - b.start) / 60) * 100}%` }}
                    >
                      <div className="font-medium truncate">{b.label}</div>
                      <div className="opacity-70">{minutesToHM(b.start)}–{minutesToHM(b.end)}</div>
                    </div>
                  ))}
              </div>
            ))}
          </React.Fragment>
        ))}
      </div>
    </div>
  );
}
