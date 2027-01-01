import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, confirmDialog, field, icon, printFootline, printLetterhead, toast } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);

/** What a person can be. The three kinds of manager can be ticked together; an office stands alone. */
const MANAGER_KINDS = ['unit', 'chemists', 'team'];
const MAY_ALSO_MANAGE = ['owner', 'super_admin'];
const OFFICES = ['employee', 'representative', 'admin_manager', 'hr_manager', 'finance_manager', 'accountant'];
const CHOICES = ['employee', 'representative', ...MANAGER_KINDS, 'admin_manager', 'hr_manager', 'finance_manager', 'accountant', 'owner', 'super_admin'];

const kindOfSeat = (seat) => ({ shift: 'chemists', team: 'team' })[seat.scope] || 'unit';
const seatKey = (seat) => `${seat.departmentId || 0}:${seat.shiftId || 0}`;

/**
 * «المنصب»: one choice that says what the person is. Saving it writes who manages
 * whom, his role and his pages together, and asks before taking a place from
 * somebody who is in it.
 */
export async function positionCard(ctx, employee) {
  const data = await api.get(`/api/employees/${employee.id}/position`);
  const seats = new Map(data.position.seats.map((seat) => [seatKey(seat), { departmentId: seat.departmentId, shiftId: seat.shiftId }]));
  const chosen = new Set(data.position.seats.map(kindOfSeat));
  // Somebody named on the departments page may have a seat before he has an account.
  if (OFFICES.includes(data.position.role) ? !chosen.size : data.position.role !== 'department_manager') chosen.add(data.position.role);
  if (!chosen.size) chosen.add('unit');

  const boxes = new Map();
  const choose = (key, on) => {
    if (on) {
      if (OFFICES.includes(key)) chosen.clear();
      else {
        for (const office of OFFICES) chosen.delete(office);
        if (MAY_ALSO_MANAGE.includes(key)) for (const other of MAY_ALSO_MANAGE) chosen.delete(other);
      }
      chosen.add(key);
    } else chosen.delete(key);
    if (!chosen.size) chosen.add('employee');
    paint();
  };
  const kinds = h(
    'div',
    { class: 'type-chips' },
    CHOICES.map((key) => {
      const box = h('input', { type: 'checkbox', onchange: (event) => choose(key, event.target.checked) });
      boxes.set(key, box);
      return h('label', { class: 'type-chip' }, box, h('span', {}, t(`position.${key}`)));
    }),
  );

  /** One tick that puts a seat in the list, or takes it out. */
  const seatChip = (seat, label) => {
    const key = seatKey(seat);
    return h(
      'label',
      { class: 'type-chip' },
      h('input', {
        type: 'checkbox',
        checked: seats.has(key),
        onchange: (event) => {
          if (event.target.checked) seats.set(key, seat);
          else seats.delete(key);
          // Every shift of a team covers each of them, so the two are never ticked together.
          if (event.target.checked && data.departments.find((unit) => unit.id === seat.departmentId)?.scope === 'team') {
            for (const [other, value] of seats) if (value.departmentId === seat.departmentId && Boolean(value.shiftId) !== Boolean(seat.shiftId)) seats.delete(other);
          }
          paint();
        },
      }),
      h('span', {}, label),
    );
  };
  const shiftChips = (departmentId) => data.shifts.map((shift) => seatChip({ departmentId, shiftId: shift.id }, i18n.pick(shift, 'name')));
  const unitRow = (unit, chips) => h('div', { class: 'seat-row' }, h('div', { class: 'seat-name' }, i18n.pick(unit, 'name')), h('div', { class: 'type-chips' }, chips));
  const pickers = {
    chemists: () => field(t('position.chemistsWhich'), h('div', { class: 'type-chips' }, shiftChips(null)), t('position.chemistsHint')),
    unit: () => {
      const units = data.departments.filter((unit) => unit.scope !== 'team');
      return field(
        t('position.unitWhich'),
        h('div', { class: 'seat-list' }, units.map((unit) => unitRow(unit, unit.scope === 'department' ? seatChip({ departmentId: unit.id, shiftId: null }, t('position.wholeUnit')) : shiftChips(unit.id)))),
        t('position.unitHint'),
      );
    },
    team: () => {
      const units = data.departments.filter((unit) => unit.scope === 'team');
      if (!units.length) return h('div', { class: 'hint' }, t('position.noTeam'));
      return field(
        t('position.teamWhich'),
        h('div', { class: 'seat-list' }, units.map((unit) => unitRow(unit, [seatChip({ departmentId: unit.id, shiftId: null }, t('position.everyShift')), ...shiftChips(unit.id)]))),
        t('position.teamHint'),
      );
    },
  };
  const detail = h('div', { class: 'grid', style: { gap: '14px' } });
  const note = h('div', { class: 'hint' });

  function paint() {
    for (const [key, box] of boxes) box.checked = chosen.has(key);
    // Becoming a representative, or stopping, changes more than the pages: say what.
    const was = data.position.role === 'representative';
    const is = chosen.has('representative');
    const lines = [is && 'position.representativeNote', is && !was && 'position.becomesRepresentative', was && !is && 'position.leavesRepresentative'].filter(Boolean);
    detail.replaceChildren(
      ...MANAGER_KINDS.filter((kind) => chosen.has(kind)).map((kind) => pickers[kind]()),
      ...lines.map((key) => h('div', { class: 'people-note' }, icon('user', { size: 18 }), h('span', {}, t(key)))),
    );
    const plain = chosen.has('employee');
    note.textContent = !data.position.hasAccount && !plain ? t('position.willMakeAccount') : t('position.effect');
  }
  paint();

  /** Only the seats of the kinds that are ticked count, so nothing hidden is saved. */
  const picked = () => {
    const scopeOf = (seat) => (seat.departmentId ? data.departments.find((unit) => unit.id === seat.departmentId)?.scope : 'shift');
    return [...seats.values()].filter((seat) => chosen.has(kindOfSeat({ scope: scopeOf(seat) })));
  };

  const slip = h('div', {});
  const save = h('button', { class: 'btn primary', type: 'button' }, t('position.save'));
  save.onclick = async () => {
    const list = picked();
    const role = [...chosen].find((key) => !MANAGER_KINDS.includes(key)) || 'department_manager';
    const empty = MANAGER_KINDS.find((kind) => chosen.has(kind) && !list.some((seat) => kindOfSeat({ scope: seat.departmentId ? data.departments.find((unit) => unit.id === seat.departmentId)?.scope : 'shift' }) === kind));
    if (empty) {
      toast(t(`position.need.${empty}`), 'error', 5000);
      return;
    }
    save.disabled = true;
    try {
      const send = (replace) => api.put(`/api/employees/${employee.id}/position`, { role, seats: list, replace });
      const result = await send(false).catch(async (error) => {
        const held = error.details?.held;
        if (!held) throw error;
        const names = held.map((row) => `${i18n.pick(row, 'name')} (${i18n.pick(row, 'seat')})`).join('، ');
        const ok = await confirmDialog({
          title: t('position.heldTitle'),
          text: `${t('position.heldBy')}: ${names}. ${t('position.heldText')}`,
          confirmLabel: t('position.replace'),
        });
        return ok ? send(true) : null;
      });
      if (!result) return;
      toast(t('position.saved'), 'success');
      if (result.account) showSlip(result.account);
      else ctx.refresh();
    } catch (error) {
      toast(error.message || t('err.generic'), 'error', 6000);
    } finally {
      save.disabled = false;
    }
  };

  /** The account made with the position: its password is on the screen once. */
  function showSlip(account) {
    data.position.hasAccount = true;
    paint();
    const node = h(
      'div',
      { class: 'print-slip' },
      printLetterhead({ title: t('emp.account'), user: ctx.user, company: ctx.meta?.company }),
      h('div', { class: 'slip-title' }, i18n.pick(ctx.meta?.company || {}, 'name')),
      h('div', { class: 'slip-name' }, i18n.pick(employee, 'name')),
      h('div', { class: 'slip-row' }, h('span', {}, t('acc.username')), h('b', {}, account.username)),
      h('div', { class: 'slip-row' }, h('span', {}, t('acc.password')), h('b', { class: 'slip-pin' }, account.password)),
      h('div', { class: 'slip-note' }, t('acc.passwordOnce')),
      printFootline({ user: ctx.user }),
      h('div', { class: 'btn-row no-print' }, h('button', { class: 'btn ghost sm', type: 'button', onclick: () => window.print() }, t('common.print'))),
    );
    slip.replaceChildren(node);
    node.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  return card({
    title: t('position.title'),
    sub: t('position.sub'),
    body: h(
      'div',
      { class: 'grid', style: { gap: '16px' } },
      data.position.hasAccount && !data.position.accountActive
        ? h('div', { class: 'people-note warning' }, icon('alert', { size: 18 }), h('span', {}, t('position.accountOff')))
        : null,
      field(t('position.what'), kinds),
      detail,
      note,
      h('div', { class: 'btn-row' }, save),
      slip,
    ),
  });
}
