export function calculateRoi(values) {
  const isLessonFunnel = values.lessonBookings !== undefined;
  const isGrowth = isLessonFunnel || values.targetClients !== undefined;
  const lessonsCompleted = isLessonFunnel ? values.lessonBookings * values.attendance / 100 : null;
  const targetClients = isLessonFunnel ? lessonsCompleted * values.lessonConversion / 100 : values.targetClients;
  const hourRate = values.hourRate ?? 0;
  const setupCash = values.fee + values.setupExtra;
  const investment = setupCash + (values.setupHours ?? 0) * hourRate;
  const hoursSaved = (values.hoursBefore ?? 0) - (values.hoursAfter ?? 0);
  const cashSaved = values.operatingBefore - values.operatingAfter;
  const addedContribution = isGrowth
    ? (targetClients - values.currentClients) * values.marginPerClient
    : 0;
  const leadsNeeded = isGrowth && !isLessonFunnel ? Math.ceil(targetClients * 100 / values.conversion) : null;
  const advertisingCost = values.leadCost === undefined ? null : leadsNeeded * values.leadCost;
  const cashEffectBeforeAds = cashSaved + addedContribution;
  const cashEffect = cashEffectBeforeAds - (advertisingCost ?? 0);
  const monthlyEffect = cashEffect + hoursSaved * hourRate;
  const breakEvenLeadCost = advertisingCost !== null && leadsNeeded > 0 && cashEffectBeforeAds >= 0
    ? cashEffectBeforeAds / leadsNeeded
    : null;
  const rows = Array.from({ length: values.months + 1 }, (_, month) => ({
    month,
    economic: monthlyEffect * month - investment,
    cash: cashEffect * month - setupCash,
  }));

  let payback = null;
  if (monthlyEffect > 0) payback = investment / monthlyEffect;
  else if (investment === 0 && monthlyEffect === 0) payback = 0;

  return {
    isGrowth,
    lessonsCompleted,
    targetClients,
    leadsNeeded,
    advertisingCost,
    breakEvenLeadCost,
    investment,
    hoursSaved,
    cashSaved,
    monthlyEffect,
    payback,
    rows,
  };
}

const currency = new Intl.NumberFormat("ru-RU", {
  style: "currency", currency: "RUB", maximumFractionDigits: 0,
});
const signedCurrency = new Intl.NumberFormat("ru-RU", {
  style: "currency", currency: "RUB", maximumFractionDigits: 0, signDisplay: "exceptZero",
});
const decimal = new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 1 });
const percent = new Intl.NumberFormat("ru-RU", { style: "percent", maximumFractionDigits: 1 });
const chartPadding = { left: 14, right: 14, top: 14, bottom: 30 };

function drawChart(canvas, model, selected) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const context = canvas.getContext("2d");
  if (!width || !height || !context) return null;

  const ratio = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * ratio);
  canvas.height = Math.round(height * ratio);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  const { left, top } = chartPadding;
  const right = width - chartPadding.right;
  const bottom = height - chartPadding.bottom;
  const months = model.rows.length - 1;
  const values = model.rows.flatMap(({ economic, cash }) => [economic, cash]);
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  const margin = (high - low) * .12 || 1000;
  const min = low - margin;
  const max = high + margin;
  const x = month => left + (right - left) * month / months;
  const y = value => bottom - (bottom - top) * (value - min) / (max - min);
  const orange = "#d94927";
  const grey = "#707887";

  const trace = key => {
    context.beginPath();
    model.rows.forEach((row, index) => {
      if (index === 0) context.moveTo(x(row.month), y(row[key]));
      else context.lineTo(x(row.month), y(row[key]));
    });
  };

  const fill = context.createLinearGradient(0, top, 0, bottom);
  fill.addColorStop(0, "#ff5a3620");
  fill.addColorStop(1, "#ff5a3604");
  trace("economic");
  context.lineTo(right, bottom);
  context.lineTo(left, bottom);
  context.closePath();
  context.fillStyle = fill;
  context.fill();

  context.font = '12px "Golos Text", system-ui, sans-serif';
  context.textBaseline = "middle";
  context.fillStyle = "#5d6472";
  const guides = [0];
  if (high > 0) guides.push(high);
  if (low < 0) guides.push(low);
  for (const value of guides) {
    const coord = y(value);
    context.strokeStyle = value === 0 ? "#9ca3af" : "#e3e5e9";
    context.setLineDash(value === 0 ? [4, 4] : []);
    context.beginPath();
    context.moveTo(left, coord);
    context.lineTo(right, coord);
    context.stroke();
  }

  context.setLineDash([]);
  context.textAlign = "center";
  const stride = Math.ceil(months / 4);
  for (let month = 0; month <= months; month++) {
    if (month === months || (month % stride === 0 && months - month >= stride)) {
      context.fillText(String(month), x(month), height - 12);
    }
  }

  if (!model.isGrowth) {
    context.lineWidth = 2;
    context.strokeStyle = grey;
    context.setLineDash([6, 4]);
    trace("cash");
    context.stroke();
    context.setLineDash([]);
  }
  context.lineWidth = 3;
  context.strokeStyle = orange;
  trace("economic");
  context.stroke();

  const point = (cx, cy, color, radius) => {
    context.beginPath();
    context.arc(cx, cy, radius, 0, Math.PI * 2);
    context.fillStyle = color;
    context.fill();
  };
  if (model.payback > 0 && model.payback <= months) {
    point(x(model.payback), y(0), "#fff", 7);
    point(x(model.payback), y(0), orange, 4);
  }

  if (selected === null) return null;
  const row = model.rows[selected];
  context.strokeStyle = "#8e96a2";
  context.lineWidth = 1;
  context.beginPath();
  context.moveTo(x(selected), top);
  context.lineTo(x(selected), bottom);
  context.stroke();
  if (!model.isGrowth) point(x(selected), y(row.cash), grey, 4);
  point(x(selected), y(row.economic), orange, 5);
  return { x: x(selected), y: y(row.economic) };
}

function mount(form) {
  const byId = id => document.getElementById(id);
  const results = byId("roi-results");
  const error = byId("roi-error");
  const canvas = byId("roi-chart");
  const tooltip = byId("roi-point");
  const fields = Array.from(form.querySelectorAll("input[name]"));
  let model;
  let selected = null;

  function renderChart() {
    if (!model) return;
    const point = drawChart(canvas, model, selected);
    tooltip.hidden = point === null;
    if (!point) return;

    const row = model.rows[selected];
    byId("roi-point-month").textContent = row.month === 0 ? "Старт" : `Месяц ${row.month}`;
    byId("roi-point-economic").textContent = signedCurrency.format(row.economic);
    if (!model.isGrowth) byId("roi-point-cash").textContent = signedCurrency.format(row.cash);
    const gap = 12;
    const { offsetWidth: width, offsetHeight: height } = tooltip;
    const maxLeft = canvas.clientWidth - width - 4;
    const maxTop = canvas.clientHeight - height - 4;
    const right = point.x + gap;
    const left = point.x - gap - width;
    let tooltipX = point.x - width / 2;
    let tooltipY = point.y - gap - height;
    if (right <= maxLeft || left >= 4) {
      tooltipX = right <= maxLeft ? right : left;
      tooltipY = point.y - height / 2;
    } else if (tooltipY < 4) {
      tooltipY = point.y + gap;
    }
    tooltip.style.left = `${Math.max(4, Math.min(maxLeft, tooltipX))}px`;
    tooltip.style.top = `${Math.max(4, Math.min(maxTop, tooltipY))}px`;
  }

  function select(index) {
    if (!model || selected === index) return;
    selected = index;
    renderChart();
  }

  function update() {
    const invalid = fields.some(field => !field.validity.valid);
    error.hidden = !invalid;
    results.hidden = invalid;
    if (invalid) {
      model = null;
      selected = null;
      tooltip.hidden = true;
      return;
    }

    const values = Object.fromEntries(fields.map(field => [field.name, field.valueAsNumber]));
    model = calculateRoi(values);
    const total = model.rows.at(-1);
    const payback = model.payback === null
      ? "Не окупается"
      : model.payback === 0 ? "Сразу" : `≈ ${decimal.format(model.payback)} мес.`;
    byId("roi-payback").textContent = payback;
    byId("roi-monthly").textContent = signedCurrency.format(model.monthlyEffect);
    byId("roi-total-label").textContent = `Итог за ${values.months} мес.`;
    byId("roi-total").textContent = signedCurrency.format(total.economic);
    byId("roi-investment").textContent = currency.format(model.investment);
    if (model.lessonsCompleted !== null) {
      byId("roi-lessons").textContent = decimal.format(model.lessonsCompleted);
      byId("roi-sales").textContent = decimal.format(model.targetClients);
    } else if (model.isGrowth) {
      byId("roi-leads").textContent = decimal.format(model.leadsNeeded);
      if (values.managers !== undefined) {
        byId("roi-leads-manager").textContent = decimal.format(Math.ceil(model.leadsNeeded / values.managers));
      }
      if (model.advertisingCost !== null) {
        byId("roi-ad-budget").textContent = currency.format(model.advertisingCost);
        byId("roi-break-even-cpl").textContent = model.breakEvenLeadCost === null
          ? "—"
          : currency.format(Math.floor(model.breakEvenLeadCost));
      }
    } else {
      byId("roi-hours").textContent = `${decimal.format(model.hoursSaved)} ч`;
      byId("roi-cash").textContent = signedCurrency.format(model.cashSaved);
    }
    byId("roi-return").textContent = model.investment > 0 ? percent.format(total.economic / model.investment) : "—";

    const tableRows = model.rows.map(row => {
      const tr = document.createElement("tr");
      const heading = document.createElement("th");
      heading.scope = "row";
      heading.textContent = row.month === 0 ? "Старт" : row.month;
      tr.append(heading);
      const amounts = model.isGrowth ? [row.economic] : [row.economic, row.cash];
      for (const value of amounts) {
        const cell = document.createElement("td");
        cell.textContent = signedCurrency.format(value);
        tr.append(cell);
      }
      return tr;
    });
    byId("roi-months").replaceChildren(...tableRows);
    if (selected !== null) selected = Math.min(selected, values.months);
    renderChart();
  }

  function inspectPointer(event) {
    if (!model) return;
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const chartWidth = rect.width - chartPadding.left - chartPadding.right;
    const fraction = (x - chartPadding.left) / chartWidth;
    select(Math.round(Math.max(0, Math.min(1, fraction)) * (model.rows.length - 1)));
  }

  function inspectKeyboard(event) {
    if (!model) return;
    const current = selected ?? 0;
    const last = model.rows.length - 1;
    const next = {
      ArrowLeft: Math.max(0, current - 1),
      ArrowRight: Math.min(last, current + 1),
      Home: 0,
      End: last,
      Escape: null,
    };
    if (!Object.hasOwn(next, event.key)) return;
    event.preventDefault();
    select(next[event.key]);
  }

  form.addEventListener("submit", event => event.preventDefault());
  form.addEventListener("input", update);
  form.addEventListener("reset", () => requestAnimationFrame(update));
  canvas.addEventListener("focus", () => select(selected ?? 0));
  canvas.addEventListener("blur", () => select(null));
  canvas.addEventListener("keydown", inspectKeyboard);
  canvas.addEventListener("pointerdown", inspectPointer);
  canvas.addEventListener("pointerleave", event => {
    if (event.pointerType === "mouse") select(null);
  });
  canvas.addEventListener("pointermove", event => {
    if (event.pointerType === "mouse") inspectPointer(event);
  });
  new ResizeObserver(renderChart).observe(canvas);
  update();
}

if (typeof document !== "undefined") {
  const form = document.getElementById("roi-form");
  if (form) mount(form);
}
