const $ = (selector) => document.querySelector(selector);
const main = $('#main');

let M;
let depts = [];
const S = {};

const esc = (value) => String(value ?? '').replace(
  /[&<>"']/g,
  (character) => `&#${character.charCodeAt(0)};`
);

const title = (text) => esc(
  text
    .replace(/__name$/, ' name')
    .replace(/_/g, ' ')
);

const fmt = (value) => esc(
  typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value)
    ? value.slice(0, 16).replace('T', ' ')
    : value
);

function toast(message, isError = false) {
  const element = $('#toast');
  element.textContent = message;
  element.className = 'show' + (isError ? ' err' : '');

  setTimeout(() => {
    element.className = '';
  }, 3500);
}

async function api(url, method = 'GET', body) {
  const response = await fetch('/api/' + url, {
    method,
    headers: body && { 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body)
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    if (response.status === 401 && url !== 'login') {
      show(false);
    }

    const message = typeof data.detail === 'string'
      ? data.detail
      : 'Something went wrong. Check the server and database.';

    toast(message, true);
    throw new Error(message);
  }

  return data;
}

function show(isAuthenticated) {
  $('#shell').hidden = !isAuthenticated;
  $('#login').hidden = isAuthenticated;
}

async function queryMeta() {
  return api('meta');
}

async function queryDepartments(staffOnly = false) {
  const suffix = staffOnly ? '?staff=1' : '';
  return api('lookup/departments' + suffix).catch(() => []);
}

async function queryStats(filters) {
  return api('stats?' + new URLSearchParams(filters));
}

async function queryTable(tableName, state) {
  return api(`data/${tableName}?${new URLSearchParams(state)}`);
}

async function queryLookup(tableName, queryString = '') {
  return api(`lookup/${tableName}${queryString}`);
}

async function queryPatient(patientId) {
  return api('patient/' + encodeURIComponent(patientId));
}

async function start() {
  M = await queryMeta();
  show(true);
  $('#who').textContent = `${M.user} (${M.role})`;

  depts = M.view.includes('departments') || M.edit.length
    ? await queryDepartments()
    : [];

  const navigationItems = ['dashboard', 'analytics', ...M.view];
  $('#nav').innerHTML = '<div class="brand">Lazy Hospital</div>'
    + navigationItems
      .map((item) => `<a href="#${item}">${title(item)}</a>`)
      .join('');

  route();
}

const deptSelect = (value, list = depts) => `
  <select name="dept" aria-label="Department">
    <option value="">All departments</option>
    ${list.map((department) => `
      <option
        value="${esc(department.id)}"
        ${department.id == value ? 'selected' : ''}
      >${esc(department.label)}</option>
    `).join('')}
  </select>
`;

const filters = (state, list) => `
  <input
    type="date"
    name="from"
    value="${esc(state.from)}"
    aria-label="From date"
  >
  <input
    type="date"
    name="to"
    value="${esc(state.to)}"
    aria-label="To date"
  >
  ${deptSelect(state.dept, list)}
`;

function table(rows, edit = false) {
  if (!rows.length) {
    return '<div class="panel">No records found. Change the filters or add a record.</div>';
  }

  const keys = Object.keys(rows[0]);

  const headers = keys
    .map((key) => `<th data-sort="${key}">${title(key)}</th>`)
    .join('');

  const body = rows.map((row, index) => {
    const cells = keys.map((key) => {
      let content;

      if (/(^|_)patient_id$/.test(key) && row[key]) {
        content = `<a href="#patient/${esc(row[key])}">${esc(row[key])}</a>`;
      } else if (/status$/.test(key) && row[key]) {
        const statusText = String(row[key])
          .replace('_', ' ')
          .toLowerCase();

        content = `
          <span class="tag ${esc(row[key])}">
            ${esc(statusText)}
          </span>
        `;
      } else {
        content = fmt(row[key]);
      }

      return `<td>${content}</td>`;
    }).join('');

    const editCell = edit
      ? `<td><button class="plain" data-edit="${index}">Edit</button></td>`
      : '';

    return `<tr>${cells}${editCell}</tr>`;
  }).join('');

  return `
    <div class="scroll">
      <table>
        <tr>${headers}${edit ? '<th></th>' : ''}</tr>
        ${body}
      </table>
    </div>
  `;
}

async function route() {
  const [page, id] = (location.hash.slice(1) || 'dashboard').split('/');

  $('#nav').classList.remove('open');
  document.querySelectorAll('nav a').forEach((link) => {
    link.classList.toggle('on', link.hash === '#' + page);
  });

  main.innerHTML = '<p>Loading…</p>'; 

  try {
    if (page === 'patient') {
      await patient(id);
    } else if (page === 'search') {
      await search(decodeURIComponent(id));
    } else if (M.tables[page]) {
      await list(page);
    } else {
      await stats(page === 'analytics');
    }
  } catch (error) {
    main.innerHTML = `<div class="panel">${esc(error.message)}</div>`;
  }
}

async function stats(analytics, state = {}) {
  const data = await queryStats(state);

  let html = `
    <h1>${analytics ? 'Analytics' : 'Dashboard'}</h1>
    <form class="bar" id="stf">
      ${filters(state)}
      <button>Apply</button>
    </form>
  `;

  const canBook = !analytics && M.edit.includes('appointments');
  const upcoming = data.lists['Upcoming appointments'];

  if (!analytics && upcoming) {
    const bookingControls = canBook
      ? `
        <div class="bar">
          ${M.edit.includes('patients')
            ? '<button id="newp">New patient: register, then book</button>'
            : ''}
          <button class="plain" id="olde">Registered patient: book</button>
        </div>
      `
      : '';

    html += `
      <section class="panel" style="margin-bottom:18px">
        <h2>Appointments</h2>
        ${bookingControls}
        <h2>Upcoming</h2>
        ${table(upcoming)}
      </section>
    `;

    delete data.lists['Upcoming appointments'];
  }

  if (!analytics) {
    html += `
      <div class="figures">
        ${Object.entries(data.cards).map(([label, value]) => `
          <div>
            ${esc(label)}
            <b>${Number(value).toLocaleString()}</b>
          </div>
        `).join('')}
      </div>
    `;
  }

  const chartKeys = Object.keys(data.charts).filter((key) =>
    analytics || /Monthly|blood|status/.test(key)
  );

  html += '<div class="cols">';

  if (!analytics) {
    html += Object.entries(data.lists).map(([label, rows]) => `
      <section>
        <h2>${label}</h2>
        ${table(rows)}
      </section>
    `).join('');
  }

  html += chartKeys.map((key) => {
    const rows = data.charts[key];
    const maximum = Math.max(...rows.map((row) => +row.v), 1);

    const chartRows = rows.map((row) => `
      <div class="row">
        <span>${esc(row.k)}</span>
        <span><i style="width:${row.v / maximum * 100}%"></i></span>
        <span>${Number(row.v).toLocaleString()}</span>
      </div>
    `).join('') || 'No data for these filters.';

    return `
      <section class="panel">
        <h2>${esc(key)}</h2>
        ${chartRows}
      </section>
    `;
  }).join('');

  html += '</div>';
  main.innerHTML = html;

  const booking = (patientId) => form(
    'appointments',
    null,
    { patient_id: patientId, status: 'SCHEDULED' }
  );

  if ($('#newp')) {
    $('#newp').onclick = () => form(
      'patients',
      null,
      { is_blood_donor: 0 },
      booking
    );
  }

  if ($('#olde')) {
    $('#olde').onclick = () => booking();
  }

  $('#stf').onsubmit = (event) => {
    event.preventDefault();

    const nextState = Object.fromEntries(new FormData(event.target));
    stats(analytics, nextState).catch(() => {});
  };
}

async function list(tableName) {
  const state = S[tableName] ??= {
    page: 1,
    q: '',
    from: '',
    to: '',
    dept: ''
  };

  const tableInfo = M.tables[tableName];
  const canEdit = M.edit.includes(tableName);
  const data = await queryTable(tableName, state);
  const pages = Math.max(1, Math.ceil(data.total / 20));

  const departmentList = tableName === 'staff'
    ? await queryDepartments(true)
    : depts;

  const shouldShowFilters = tableInfo.date || 'dept_id' in tableInfo.fields;

  main.innerHTML = `
    <h1 style="text-transform:capitalize">${title(tableName)}</h1>

    <form class="bar" id="ff">
      <input
        name="q"
        value="${esc(state.q)}"
        placeholder="Search"
      >
      ${shouldShowFilters ? filters(state, departmentList) : ''}
      <button>Apply</button>

      ${canEdit
        ? '<button type="button" id="new">Add record</button>'
        : ''}

      <a href="/api/data/${tableName}?${new URLSearchParams({
        ...state,
        export: 1
      })}">Export to Excel (CSV)</a>

      <button
        type="button"
        class="plain"
        onclick="print()"
      >Print or PDF</button>
    </form>

    ${table(data.rows, canEdit)}

    <div class="bar">
      <button
        class="plain"
        id="prev"
        ${state.page <= 1 ? 'disabled' : ''}
      >Previous</button>

      <span>Page ${state.page} of ${pages}, ${data.total} records</span>

      <button
        class="plain"
        id="next"
        ${state.page >= pages ? 'disabled' : ''}
      >Next</button>
    </div>
  `;

  const reload = () => list(tableName).catch(() => {});

  $('#ff').onsubmit = (event) => {
    event.preventDefault();

    Object.assign(
      state,
      Object.fromEntries(new FormData(event.target)),
      { page: 1 }
    );

    reload();
  };

  $('#prev').onclick = () => {
    state.page--;
    reload();
  };

  $('#next').onclick = () => {
    state.page++;
    reload();
  };

  if (canEdit) {
    $('#new').onclick = () => form(tableName);
  }

  main.querySelectorAll('[data-edit]').forEach((button) => {
    button.onclick = () => form(
      tableName,
      data.rows[button.dataset.edit]
    );
  });

  main.querySelectorAll('[data-sort]').forEach((header) => {
    header.onclick = () => {
      if (header.dataset.sort.includes('__')) {
        return;
      }

      state.dir = state.sort === header.dataset.sort && state.dir === 'asc'
        ? 'desc'
        : 'asc';

      state.sort = header.dataset.sort;
      reload();
    };
  });
}

async function form(tableName, row, preset = {}, done) {
  const tableInfo = M.tables[tableName];
  const dialog = $('#dlg');

  const options = (list, value) => `
    <option value="">Choose</option>
    ${list.map((option) => `
      <option
        value="${esc(option.id)}"
        ${option.id == value ? 'selected' : ''}
      >${esc(option.label)}</option>
    `).join('')}
  `;

  let fieldsHtml = '';

  for (const [fieldName, fieldType] of Object.entries(tableInfo.fields)) {
    const value = row?.[fieldName] ?? preset[fieldName] ?? '';
    let control;

    if (Array.isArray(fieldType)) {
      control = `
        <select name="${fieldName}">
          ${options(
            fieldType.map((option) => ({
              id: option,
              label: option
            })),
            value
          )}
        </select>
      `;
    } else if (fieldType === 'bool') {
      control = `
        <select name="${fieldName}">
          ${options([
            { id: 1, label: 'Yes' },
            { id: 0, label: 'No' }
          ], value)}
        </select>
      `;
    } else if (fieldType.startsWith('ref:')) {
      let lookupName = fieldType.slice(4);
      let queryString = '';

      if (fieldName === 'mother_patient_id') {
        queryString = '?gender=Female';
      } else if (tableName === 'staff' && fieldName === 'dept_id') {
        queryString = '?staff=1';
      }

      const lookupRows = await queryLookup(lookupName, queryString);

      control = `
        <select name="${fieldName}">
          ${options(
            lookupRows.map((option) => ({
              id: option.id,
              label: `${option.label} · ${option.id}`
            })),
            value
          )}
        </select>
      `;
    } else {
      const inputType = fieldType === 'datetime'
        ? 'datetime-local'
        : fieldType === 'int'
          ? 'number'
          : fieldType;

      const inputValue = fieldType === 'datetime'
        ? String(value).slice(0, 16)
        : value;

      control = `
        <input
          name="${fieldName}"
          type="${inputType}"
          ${fieldType === 'number' ? 'step="0.01"' : ''}
          value="${esc(inputValue)}"
        >
      `;
    }

    fieldsHtml += `
      <label>
        ${title(fieldName)}
        ${control.replace(/(<\w+ )/, '$1required ')}
      </label>
    `;
  }

  dialog.innerHTML = `
    <form>
      <h2>${row ? 'Edit' : 'Add'} record: ${title(tableName)}</h2>
      ${fieldsHtml}

      <div class="bar">
        <button>Save</button>
        <button type="button" class="plain" id="cancel">Cancel</button>
      </div>
    </form>
  `;

  dialog.showModal();
  $('#cancel').onclick = () => dialog.close();

  const formElement = dialog.querySelector('form');
  const department = formElement.elements.dept_id;
  const doctor = formElement.elements.doctor_id;

  if (department && doctor) {
    const fillDoctors = async (selectedDoctor) => {
      const doctors = department.value
        ? await queryLookup(
            'doctors',
            '?dept=' + encodeURIComponent(department.value)
          )
        : [];

      doctor.innerHTML = options(doctors, selectedDoctor);
    };

    department.onchange = () => fillDoctors();
    fillDoctors(row?.doctor_id);
  }

  formElement.onsubmit = async (event) => {
    event.preventDefault();

    if (!confirm('Save this record?')) {
      return;
    }

    try {
      const result = await api(
        `data/${tableName}${row
          ? '/' + encodeURIComponent(row[tableInfo.pk])
          : ''}`,
        row ? 'PUT' : 'POST',
        Object.fromEntries(new FormData(formElement))
      );

      dialog.close();
      toast('Saved ' + result.id);
      route();

      if (done) {
        done(result.id);
      }
    } catch {
      // error.
    }
  };
}

async function patient(patientId) {
  const data = await queryPatient(patientId);

  main.innerHTML = `
    <h1>${esc(data.patient.name)}</h1>

    <button class="plain" onclick="print()">Print or PDF</button>
    ${table([data.patient])}
    ${Object.entries(data.history).map(([tableName, rows]) => `
      <h2>${title(tableName)}</h2>
      ${table(rows)}
    `).join('')}
  `;
}

async function search(query) {
  const tableNames = [
    'patients',
    'doctors',
    'departments',
    'appointments',
    'admissions',
    'discharges',
    'blood_bank',
    'billing'
  ].filter((tableName) => M.view.includes(tableName));

  const results = await Promise.all(
    tableNames.map((tableName) =>
      api(`data/${tableName}?q=${encodeURIComponent(query)}`)
    )
  );

  const resultHtml = results.map((result, index) => {
    if (!result.total) {
      return '';
    }

    return `
      <h2>${title(tableNames[index])} (${result.total})</h2>
      ${table(result.rows.slice(0, 5))}
    `;
  }).join('');

  main.innerHTML = `
    <h1>Results for “${esc(query)}”</h1>
    ${resultHtml || `
      <div class="panel">
        Nothing matched. Try a shorter name or an ID.
      </div>
    `}
  `;
}

$('#lf').onsubmit = async (event) => {
  event.preventDefault();

  try {
    await api(
      'login',
      'POST',
      Object.fromEntries(new FormData(event.target))
    );

    event.target.reset();
    start();
  } catch {
    // error.
  }
};

$('#out').onclick = async () => {
  await api('logout', 'POST');
  location.hash = '';
  location.reload();
};

$('#menu').onclick = () => {
  $('#nav').classList.toggle('open');
};

$('#sf').onsubmit = (event) => {
  event.preventDefault();

  const query = event.target.q.value.trim();

  if (query) {
    location.hash = 'search/' + encodeURIComponent(query);
  }
};

window.onhashchange = route;

start().catch(() => show(false));
