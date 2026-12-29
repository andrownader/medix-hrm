import { api } from '../api.js';
import i18n from '../i18n.js';
import { h, card, pageHead, select, statusBadge, toast, field, input, table, emptyState, confirmDialog, printLetterhead, printFootline, tabbed } from '../ui.js';

const t = (key, fallback) => i18n.t(key, fallback);

export async function renderSettings(ctx) {
  const data = await api.settings();
  const entitlements = await api.leaveEntitlements().catch(() => null);
  const map = Object.fromEntries(data.settings.map((s) => [s.key, s.value]));

  async function save(key, value) {
    try {
      await api.saveSettings({ [key]: value });
      toast(t('common.saved'), 'success', 1800);
    } catch (error) {
      toast(error.message, 'error');
    }
  }

  const checkbox = (label, checked, onChange) => {
    const box = h('input', { type: 'checkbox', checked });
    box.addEventListener('change', () => onChange(box.checked));
    return h(
      'label',
      { style: { display: 'flex', alignItems: 'center', gap: '9px', padding: '7px 0', fontSize: '13.5px' } },
      box,
      h('span', {}, label),
    );
  };

  const attendanceCard = card({
    title: t('set.attendancePolicy'),
    sub: t('set.savedNote'),
    body: [
      field(
        t('set.approvalMode'),
        select({
          value: map['attendance.approval_mode'],
          options: ['exceptions', 'all', 'none'].map((mode) => ({ value: mode, label: t(`set.mode.${mode}`) })),
          onChange: (value) => save('attendance.approval_mode', value),
        }),
      ),
      h('div', { class: 'field' }, h('label', {}, t('set.flags'))),
      h(
        'div',
        { style: { display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '4px 18px', marginBlockEnd: '10px' } },
        ['late', 'early_departure', 'overtime', 'out_of_geofence'].map((flag) =>
          checkbox(t(`set.flag.${flag}`), (map['attendance.approval_flags'] || []).includes(flag), (checked) => {
            const current = new Set(map['attendance.approval_flags'] || []);
            if (checked) current.add(flag);
            else current.delete(flag);
            map['attendance.approval_flags'] = [...current];
            save('attendance.approval_flags', [...current]);
          }),
        ),
      ),
      h('div', { class: 'field-row' },
        field(
          t('set.geofence'),
          select({
            value: map['attendance.geofence_enforcement'],
            options: ['flag', 'block'].map((mode) => ({ value: mode, label: t(`set.geo.${mode}`) })),
            onChange: (value) => save('attendance.geofence_enforcement', value),
          }),
        ),
        field(
          t('att.duplicateWindow'),
          input({
            type: 'number',
            value: map['attendance.duplicate_window_minutes'],
            onchange: (event) => save('attendance.duplicate_window_minutes', Number(event.target.value)),
          }),
        ),
      ),
      h('div', { class: 'field' }, h('label', {}, t('set.methods'))),
      h(
        'div',
        { style: { display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: '4px' } },
        ['gps', 'web', 'qr', 'wifi', 'fingerprint'].map((method) =>
          checkbox(t(`method.${method}`), (map['attendance.methods'] || []).includes(method), (checked) => {
            const current = new Set(map['attendance.methods'] || []);
            if (checked) current.add(method);
            else current.delete(method);
            map['attendance.methods'] = [...current];
            save('attendance.methods', [...current]);
          }),
        ),
      ),
      checkbox(t('set.gpsRequired'), Boolean(map['attendance.gps_required']), (checked) =>
        save('attendance.gps_required', checked),
      ),
    ],
  });

  const leaveCard = card({
    title: t('set.leavePolicy'),
    body: [
      h('div', { class: 'field-row' },
        field(
          t('set.annualEntitlement'),
          input({
            type: 'number',
            value: map['leave.annual_entitlement'],
            onchange: (event) => save('leave.annual_entitlement', Number(event.target.value)),
          }),
        ),
        field(
          t('set.sickEntitlement'),
          input({
            type: 'number',
            value: map['leave.sick_entitlement'],
            onchange: (event) => save('leave.sick_entitlement', Number(event.target.value)),
          }),
        ),
      ),
      field(
        i18n.lang === 'ar' ? 'أيام العمل الأسبوعية' : 'Working days',
        h(
          'div',
          { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
          [
            ['0', 'الأحد', 'Sun'],
            ['1', 'الاثنين', 'Mon'],
            ['2', 'الثلاثاء', 'Tue'],
            ['3', 'الأربعاء', 'Wed'],
            ['4', 'الخميس', 'Thu'],
            ['5', 'الجمعة', 'Fri'],
            ['6', 'السبت', 'Sat'],
          ].map(([value, ar, en]) => {
            const active = (map['work.working_days'] || []).map(Number).includes(Number(value));
            return h(
              'button',
              {
                class: `btn sm ${active ? 'soft' : 'ghost'}`,
                onclick: (event) => {
                  const current = new Set((map['work.working_days'] || []).map(Number));
                  if (current.has(Number(value))) current.delete(Number(value));
                  else current.add(Number(value));
                  map['work.working_days'] = [...current].sort();
                  save('work.working_days', [...current].sort());
                  event.currentTarget.className = `btn sm ${current.has(Number(value)) ? 'soft' : 'ghost'}`;
                },
              },
              i18n.lang === 'ar' ? ar : en,
            );
          }),
        ),
      ),
    ],
  });

  const chainCard = card({
    title: t('set.chain'),
    sub: t('set.chainHint'),
    body: data.policies.map((policy) => {
      let levels = [];
      try {
        levels = JSON.parse(policy.levels_json);
      } catch {
        levels = [];
      }
      return h(
        'div',
        { style: { marginBlockEnd: '14px' } },
        h('div', { style: { fontWeight: '600', fontSize: '13.5px', marginBlockEnd: '4px' } }, t(`appr.type.${policy.request_type}`)),
        h(
          'div',
          { class: 'chip-row' },
          levels.map((level, index) => [
            h('span', { class: 'chip' }, `${index + 1}. ${t(`appr.role.${level.role}`, level.role)}`),
            index < levels.length - 1 ? h('span', { class: 'muted' }, '→') : null,
          ]),
        ),
      );
    }),
  });

  const rolesCard = card({
    title: t('set.roles'),
    body: h(
      'div',
      { class: 'kv' },
      data.roles.flatMap((role) => [
        h('span', { class: 'k' }, i18n.pick(role, 'name')),
        h('span', { class: 'v' }, `${i18n.fmtNumber(role.users)} ${t('common.records')}`),
      ]),
    ),
  });

  // Entitlements per shift and leave type: the owner or HR sets the days here,
  // and every change is written to the audit log.
  const entitlementCard = entitlements
    ? card({
        title: t('set.entitlements'),
        sub: t('set.entitlementsHint'),
        body: [
          h(
            'div',
            { class: 'grid', style: { gap: '10px' } },
            entitlements.shifts.map((shift) => {
              // مرضي has no entitlement: only the capped types are set here.
              const inputs = entitlements.types.filter((type) => type.key !== 'sick').map((type) => {
                const row = (entitlements.rows || []).find(
                  (entry) => entry.shiftId === shift.id && entry.leaveTypeId === type.id,
                );
                const box = input({ type: 'number', min: 0, step: 0.5, value: row ? row.entitledDays : 0 });
                return { type, box };
              });
              return h(
                'div',
                { class: 'field-row', style: { alignItems: 'flex-end' } },
                h('div', { class: 'field' }, h('label', {}, i18n.pick(shift, 'name'))),
                inputs.map((entry) => field(i18n.pick(entry.type, 'name'), entry.box)),
                h(
                  'button',
                  {
                    class: 'btn sm primary',
                    onclick: async () => {
                      try {
                        const saved = await api.saveLeaveEntitlements({
                          year: entitlements.year,
                          entries: inputs.map((entry) => ({
                            shiftId: shift.id,
                            leaveTypeId: entry.type.id,
                            entitledDays: Number(entry.box.value || 0),
                          })),
                        });
                        // A save that stored nothing must not look like a save.
                        if (!saved || !Array.isArray(saved.changed) || !saved.changed.length) {
                          toast(t('common.saveFailed', 'لم يتم الحفظ، حاول مرة أخرى'), 'error', 5000);
                          return;
                        }
                        toast(t('common.saved'), 'success', 2000);
                      } catch (error) {
                        toast(error.message, 'error', 5000);
                      }
                    },
                  },
                  t('common.save'),
                ),
              );
            }),
          ),
        ],
      })
    : null;

  const insuranceCard = card({
    title: t('set.insurance'),
    sub: t('set.insuranceSub'),
    body: [
      checkbox(t('set.insuranceOn'), Boolean(map['payroll.insurance_enabled']), (checked) =>
        save('payroll.insurance_enabled', checked),
      ),
      field(
        t('set.insuranceAmount'),
        input({
          type: 'number',
          value: String(map['payroll.insurance_monthly'] ?? 10),
          onchange: (event) => save('payroll.insurance_monthly', Number(event.target.value)),
        }),
      ),
    ],
  });


  // The public holiday calendar. A holiday is a closed day: it is never an
  // absence and never costs a shift, so the owner keeps this list himself.
  const holidaysCard = card({
    title: t('set.holidays', 'الأعياد الرسمية'),
    sub: t('set.holidaysSub', 'اليوم اللي هنا مش بيتحسب غياب ولا بيتخصم منه شفت — للموظفين اللي العيد بتاعهم. الأعياد الدينية بتتحدد بالرؤية، ضيفها بنفسك وحدد لمين.'),
    body: [
      h('div', { class: 'grid', style: { gap: '10px' } }, h('div', { class: 'hint' }, t('common.loading'))),
    ],
  });

  async function paintHolidays() {
    const box = holidaysCard.querySelector('.grid');
    const data = await api.holidays().catch(() => ({ items: [] }));
    const scopeSelect = (item) =>
      select({
        options: [
          { value: 'all', label: t('set.scopeAll', 'للكل') },
          { value: 'muslim', label: t('set.scopeMuslim', 'للمسلمين') },
          { value: 'christian', label: t('set.scopeChristian', 'للمسيحيين') },
        ],
        value: item.scope || 'all',
        onChange: async (value) => {
          try {
            await api.updateHoliday(item.id, { scope: value });
            toast(t('set.holidayScopeChanged', 'نطاق العيد اتغير'), 'success');
            await paintHolidays();
          } catch (error) {
            toast(error.message, 'error', 5000);
            await paintHolidays();
          }
        },
      });
    const rows = data.items.map((item) =>
      h(
        'div',
        { class: 'bar-row', style: { alignItems: 'center' } },
        h('span', { class: 'bar-label' }, `${i18n.fmtDate(item.date)} · ${i18n.pick({ nameAr: item.nameAr, nameEn: item.nameEn }, 'name')}`),
        // The scope and the delete share one cell: the row is a two-column grid,
        // and a third child would drop the button onto a line of its own.
        h(
          'div',
          { style: { display: 'flex', gap: '8px', alignItems: 'center' } },
          scopeSelect(item),
          h(
            'button',
            {
              class: 'btn ghost sm',
              onclick: async () => {
                await api.deleteHoliday(item.id);
                toast(t('set.holidayDeleted', 'العيد اتشال'), 'success');
                await paintHolidays();
              },
            },
            t('common.delete', 'حذف'),
          ),
        ),
      ),
    );
    const dateInput = input({ type: 'date' });
    const nameInput = input({ placeholder: t('set.holidayName', 'اسم العيد') });
    const scopeInput = select({
      options: [
        { value: 'all', label: t('set.scopeAll', 'للكل') },
        { value: 'muslim', label: t('set.scopeMuslim', 'للمسلمين') },
        { value: 'christian', label: t('set.scopeChristian', 'للمسيحيين') },
      ],
      value: 'all',
    });
    const add = h(
      'button',
      {
        class: 'btn primary sm',
        onclick: async () => {
          try {
            await api.createHoliday({
              date: dateInput.value,
              name_ar: nameInput.value,
              name_en: nameInput.value,
              scope: scopeInput.value,
            });
            dateInput.value = '';
            nameInput.value = '';
            toast(t('set.holidayAdded', 'العيد اتضاف'), 'success');
            await paintHolidays();
          } catch (error) {
            toast(error.message, 'error', 5000);
          }
        },
      },
      t('common.add', 'إضافة'),
    );
    while (box.firstChild) box.firstChild.remove();
    box.append(
      ...(rows.length ? rows : [h('div', { class: 'hint' }, t('set.noHolidays', 'مفيش أعياد مسجلة'))]),
      h('div', { class: 'toolbar', style: { marginBlockStart: '8px' } }, dateInput, nameInput, scopeInput, add),
    );
  }


  // The penalty catalogue: named penalties with a ceiling, chosen rather than typed.
  const penaltiesCard = card({
    title: t('set.penalties', 'الجزاءات'),
    sub: t('set.penaltiesSub', 'قائمة جزاءات بأسماء وحد أقصى لكل واحد، والمدير يختار منها بدل ما يكتب رقم من دمّه.'),
    body: [h('div', { class: 'grid', style: { gap: '10px' } }, h('div', { class: 'hint' }, t('common.loading')))],
  });

  async function paintPenalties() {
    const box = penaltiesCard.querySelector('.grid');
    const data = await api.penalties().catch(() => ({ items: [] }));
    const kindLabel = (kind) =>
      kind === 'shift' ? t('ded.kindShift', 'شفت كامل') : kind === 'half_shift' ? t('ded.kindHalf', 'نصف شفت') : t('ded.kindFixed', 'مبلغ ثابت بالجنيه');
    const rows = data.items.map((item) =>
      h(
        'div',
        { class: 'bar-row', style: { alignItems: 'center' } },
        h('span', { class: 'bar-label' }, `${i18n.pick({ nameAr: item.nameAr, nameEn: item.nameEn }, 'name')} · ${kindLabel(item.kind)}${item.maxAmount ? ` · ${t('set.penaltyCeiling', 'أقصى')} ${i18n.fmtNumber(item.maxAmount)}` : ''}`),
        h(
          'button',
          {
            class: 'btn ghost sm',
            onclick: async () => {
              await api.disablePenalty(item.id);
              toast(t('set.penaltyOff', 'الجزاء اتوقف'), 'success');
              await paintPenalties();
            },
          },
          t('set.penaltyDisable', 'إيقاف'),
        ),
      ),
    );
    const nameInput = input({ placeholder: t('set.penaltyName', 'اسم الجزاء') });
    const kindSelect = select({
      value: 'fixed',
      options: [
        { value: 'fixed', label: t('ded.kindFixed', 'مبلغ ثابت بالجنيه') },
        { value: 'shift', label: t('ded.kindShift', 'شفت كامل') },
        { value: 'half_shift', label: t('ded.kindHalf', 'نصف شفت') },
      ],
    });
    const amountInput = input({ type: 'number', placeholder: t('set.penaltyAmount', 'المبلغ') });
    const maxInput = input({ type: 'number', placeholder: t('set.penaltyCeiling', 'أقصى مبلغ') });
    const add = h(
      'button',
      {
        class: 'btn primary sm',
        onclick: async () => {
          try {
            await api.createPenalty({
              name_ar: nameInput.value,
              name_en: nameInput.value,
              kind: kindSelect.value,
              amount: Number(amountInput.value || 0),
              max_amount: Number(maxInput.value || 0),
            });
            nameInput.value = '';
            amountInput.value = '';
            maxInput.value = '';
            toast(t('set.penaltyAdded', 'الجزاء اتضاف'), 'success');
            await paintPenalties();
          } catch (error) {
            toast(error.message, 'error', 5000);
          }
        },
      },
      t('common.add', 'إضافة'),
    );
    while (box.firstChild) box.firstChild.remove();
    box.append(
      ...(rows.length ? rows : [h('div', { class: 'hint' }, t('set.noPenalties', 'مفيش جزاءات'))]),
      h('div', { class: 'toolbar', style: { marginBlockStart: '8px' } }, nameInput, kindSelect, amountInput, maxInput, add),
    );
  }


  // Where notifications go, and what each channel still needs before it can send.
  const notifyCard = card({
    title: t('set.notify', 'الإشعارات'),
    sub: t('set.notifySub', 'قواعد جاهزة: موافقة مستنية، بصمة ناقصة، آخر الشهر. الإشعار جوه النظام شغال، والإيميل والواتساب مستنيين حساب إرسال.'),
    body: [h('div', { class: 'grid', style: { gap: '10px' } }, h('div', { class: 'hint' }, t('common.loading')))],
  });

  async function paintNotify() {
    const box = notifyCard.querySelector('.grid');
    const data = await api.notificationChannels().catch(() => null);
    if (!data) {
      while (box.firstChild) box.firstChild.remove();
      box.append(h('div', { class: 'hint' }, t('err.generic')));
      return;
    }
    const rows = ['in_app', 'email', 'whatsapp'].map((key) => {
      const channel = data.channels[key];
      const label = key === 'in_app' ? t('set.notifyInApp', 'جوه النظام') : key === 'email' ? t('set.notifyEmail', 'إيميل') : t('set.notifyWhatsApp', 'واتساب');
      const state = channel.enabled && channel.configured ? t('set.notifyOn', 'شغال') : t('set.notifyOff', 'متوقف');
      return h(
        'div',
        { class: 'bar-row', style: { alignItems: 'flex-start' } },
        h(
          'span',
          { class: 'bar-label' },
          h('div', {}, `${label} — ${state}`),
          channel.reason && !(channel.enabled && channel.configured)
            ? h('div', { class: 'hint' }, i18n.lang === 'ar' ? channel.reason : channel.reasonEn || channel.reason)
            : null,
        ),
      );
    });
    const runNow = h(
      'button',
      {
        class: 'btn ghost sm',
        onclick: async () => {
          const result = await api.runNotificationRules().catch((error) => ({ error }));
          if (result.error) {
            toast(result.error.message, 'error', 5000);
            return;
          }
          toast(
            `${t('set.notifyRan', 'اتشغلت')} · ${result.missingPunch + result.approvalWaiting + result.monthEnd}`,
            'success',
          );
        },
      },
      t('set.notifyRunNow', 'شغّل القواعد دلوقتي'),
    );
    while (box.firstChild) box.firstChild.remove();
    box.append(...rows, h('div', { class: 'toolbar', style: { marginBlockStart: '8px' } }, runNow));
  }

  const kioskCard = card({
    title: t('set.kiosk'),
    body: h('div', { class: 'grid', style: { gap: '10px' } }, h('div', { class: 'hint' }, t('common.loading'))),
  });

  async function paintKiosk() {
    const box = kioskCard.querySelector('.grid');
    const data = await api.kioskDevices().catch(() => ({ items: [] }));
    const rows = data.items.map((device) =>
      h(
        'div',
        { class: 'bar-row', style: { alignItems: 'center' } },
        h(
          'span',
          { class: 'bar-label' },
          `${device.label} · ${i18n.pick({ nameAr: device.branchAr, nameEn: device.branchEn }, 'name') || ''}`,
        ),
        statusBadge(device.status === 'active' ? 'active' : device.status === 'revoked' ? 'disabled' : 'expired'),
        h(
          'span',
          { class: 'btn-row' },
          h(
            'button',
            {
              class: 'btn ghost sm',
              onclick: async () => {
                const rotated = await api.rotateKiosk(device.id);
                showSetupLink(rotated.device.id, rotated.secret);
                await paintKiosk();
              },
            },
            t('set.kioskRotate'),
          ),
          device.status === 'active'
            ? h(
                'button',
                {
                  class: 'btn ghost sm',
                  onclick: async () => {
                    await api.revokeKiosk(device.id);
                    await paintKiosk();
                  },
                },
                t('set.kioskRevoke'),
              )
            : null,
        ),
      ),
    );

    const label = h('input', { class: 'input', placeholder: t('set.kioskLabel') });
    const branch = select({
      options: ctx.meta.branches.map((b) => ({ value: b.id, label: i18n.pick(b, 'name') })),
    });
    const days = h('input', { class: 'input', type: 'number', value: '90', min: '1', max: '365' });
    const link = h('div', { class: 'hint', id: 'kiosk-setup-link' });

    const form = h(
      'div',
      { class: 'grid', style: { gap: '8px', marginBlockStart: '10px' } },
      label,
      branch,
      days,
      h(
        'button',
        {
          class: 'btn primary sm',
          onclick: async () => {
            try {
              const created = await api.authoriseKiosk({
                label: label.value.trim(),
                branch_id: branch.value,
                days: Number(days.value || 90),
              });
              showSetupLink(created.device.id, created.secret, link);
              label.value = '';
              await paintKiosk();
            } catch (error) {
              toast(error.message || t('err.generic'), 'error', 4000);
            }
          },
        },
        t('set.kioskAuthorise'),
      ),
      link,
    );

    box.replaceChildren(
      h('div', { class: 'hint' }, t('set.kioskHint')),
      ...(rows.length ? rows : [h('div', { class: 'hint' }, t('set.kioskNone'))]),
      form,
    );
  }

  function showSetupLink(deviceId, secret, holder) {
    const url = `${location.origin}/kiosk.html?d=${deviceId}&s=${encodeURIComponent(secret)}`;
    const target = holder || document.getElementById('kiosk-setup-link');
    if (!target) return;
    target.replaceChildren(
      h('div', {}, t('set.kioskLink')),
      h('a', { href: url, target: '_blank', rel: 'noreferrer', style: { wordBreak: 'break-all' } }, url),
    );
  }


  // Accounts: the owner creates the logins that are not payroll employees — the
  // finance manager and the accounts manager sign in with a username.
  let usersCard = null;
  const passwordSlip = h('div', {});
  function showPasswordSlip(result) {
    const slip = h(
      'div',
      { class: 'print-slip' },
      printLetterhead({ title: t('set.resetPassword'), user: ctx.user, company: ctx.meta?.company }),
      h('div', { class: 'slip-title' }, i18n.pick(ctx.meta?.company || {}, 'name')),
      h('div', { class: 'slip-name' }, result.username || result.email || ''),
      h('div', { class: 'slip-row' }, h('span', {}, t('set.username')), h('b', {}, result.username || result.email || '')),
      h('div', { class: 'slip-row' }, h('span', {}, t('set.password')), h('b', { class: 'slip-pin' }, result.password)),
      h('div', { class: 'slip-note' }, t('set.tempPasswordOnce')),
      h('div', { class: 'slip-note' }, t('set.tempPasswordMustChange')),
      printFootline({ user: ctx.user }),
      h(
        'div',
        { class: 'btn-row no-print' },
        h('button', { class: 'btn ghost sm', onclick: () => window.print() }, t('common.print')),
      ),
    );
    passwordSlip.replaceChildren(slip);
    slip.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }
  if ((ctx.user.permissions || []).includes('users.manage')) {
    const accounts = await api.users().catch(() => null);
    if (accounts) {
      const username = input({ placeholder: 'username', autocomplete: 'off' });
      const email = input({ type: 'email', placeholder: t('set.email'), autocomplete: 'off' });
      const password = input({ type: 'password', placeholder: t('set.password'), autocomplete: 'new-password' });
      const role = select({
        options: accounts.roles.map((item) => ({
          value: item.key,
          label: i18n.lang === 'ar' ? item.nameAr : item.nameEn,
        })),
        value: 'finance_manager',
      });
      const createButton = h(
        'button',
        {
          class: 'btn primary sm',
          onclick: async () => {
            try {
              await api.createUser({
                username: username.value.trim(),
                email: email.value.trim() || null,
                password: password.value,
                role: role.value,
              });
              toast(t('set.userCreated'), 'success');
              ctx.refresh();
            } catch (error) {
              toast(error.message, 'error', 5000);
            }
          },
        },
        t('set.createUser'),
      );

      usersCard = card({
        title: t('set.users'),
        sub: t('set.usersHint'),
        flush: false,
        body: [
          accounts.items.length
            ? table({
                columns: [
                  { label: t('set.username'), render: (row) => row.username || row.email || '—' },
                  { label: t('set.role'), render: (row) => (i18n.lang === 'ar' ? row.roleAr : row.roleEn) },
                  {
                    label: t('common.employee'),
                    render: (row) =>
                      row.employeeCode ? `${row.employeeCode} · ${i18n.pick({ nameAr: row.employeeNameAr, nameEn: row.employeeNameEn }, 'name')}` : '—',
                  },
                  { label: t('set.lastLogin'), render: (row) => (row.lastLoginAt ? i18n.fmtDateTime(row.lastLoginAt) : '—') },
                  { label: t('common.status'), render: (row) => statusBadge(row.isActive ? 'active' : 'disabled') },
                  {
                    label: t('common.actions'),
                    render: (row) =>
                      h(
                        'div',
                        { class: 'btn-row' },
                        h(
                          'button',
                          {
                            class: 'btn ghost sm',
                            onclick: async () => {
                              try {
                                await api.updateUser(row.id, { is_active: !row.isActive });
                                toast(t('common.saved'), 'success');
                                ctx.refresh();
                              } catch (error) {
                                toast(error.message, 'error', 5000);
                              }
                            },
                          },
                          row.isActive ? t('set.disable') : t('set.enable'),
                        ),
                        // A forgotten password is the one thing that locks a
                        // manager out for good. This hands him a temporary one,
                        // shown once, and forces a change at the next sign-in.
                        h(
                          'button',
                          {
                            class: 'btn ghost sm',
                            onclick: async () => {
                              const ok = await confirmDialog({
                                title: t('set.resetPassword'),
                                text: t('set.resetPasswordConfirm'),
                                confirmLabel: t('set.resetPassword'),
                                cancelLabel: t('common.back'),
                              });
                              if (!ok) return;
                              try {
                                const result = await api.resetUserPassword(row.id);
                                showPasswordSlip(result);
                                toast(t('set.resetPasswordDone'), 'success', 3000);
                              } catch (error) {
                                toast(error.message, 'error', 5000);
                              }
                            },
                          },
                          t('set.resetPassword'),
                        ),
                      ),
                  },
                ],
                rows: accounts.items,
              })
            : emptyState(t('set.users'), t('set.usersHint')),
          h('div', { class: 'grid', style: { gap: '10px', marginBlockStart: '14px' } },
            h('div', { class: 'grid cols-2', style: { gap: '10px' } },
              field(t('set.username'), username),
              field(t('set.role'), role),
            ),
            h('div', { class: 'grid cols-2', style: { gap: '10px' } },
              field(t('set.email'), email),
              field(t('set.password'), password),
            ),
            createButton,
            passwordSlip,
          ),
        ],
      });
    }
  }

  paintKiosk();
  paintHolidays();
  paintPenalties();
  paintNotify();

  const shiftsCard = (ctx.user.permissions || []).includes('shifts.manage')
    ? card({
        title: t('shifts.title'),
        sub: t('shifts.sub'),
        body: h(
          'div',
          { class: 'btn-row', style: { justifyContent: 'space-between', alignItems: 'center' } },
          h('span', { class: 'hint' }, t('shifts.openHint')),
          h('a', { class: 'btn primary sm', href: '#/shifts' }, t('shifts.open')),
        ),
      })
    : null;

  // The branches and their points on the map. Attendance compares each punch
  // with the point of the person's own branch.
  const branchCard = card({
    title: t('set.branches'),
    sub: t('set.branchesHint'),
    body: h('div', { class: 'grid', style: { gap: '10px' } }, h('div', { class: 'hint' }, t('common.loading'))),
  });

  async function paintBranches(editing = null) {
    const box = branchCard.querySelector('.grid');
    const { branches } = await api.branches().catch(() => ({ branches: [] }));
    const rows = branches.map((branch) =>
      h(
        'div',
        { class: 'bar-row', style: { alignItems: 'center' } },
        h(
          'div',
          {},
          h('b', {}, i18n.pick(branch, 'name')),
          h(
            'div',
            { class: 'hint' },
            // A Latin code between two numbers would shuffle an Arabic line.
            h('bdi', {}, `${branch.staff} ${t('set.branchStaff')}`),
            ' · ',
            h('bdi', {}, branch.latitude == null ? t('set.labUnset') : `${branch.geofenceRadiusM} ${t('set.meters')}`),
            ' · ',
            `${t('set.branchCode')} `,
            h('bdi', {}, branch.code),
          ),
        ),
        h(
          'span',
          { class: 'btn-row' },
          branch.latitude == null
            ? null
            : h(
                'a',
                {
                  class: 'btn ghost sm',
                  target: '_blank',
                  rel: 'noreferrer',
                  href: `https://www.google.com/maps/search/?api=1&query=${branch.latitude},${branch.longitude}`,
                },
                t('set.branchMap'),
              ),
          h('button', { class: 'btn ghost sm', onclick: () => paintBranches(branch) }, t('common.edit')),
        ),
      ),
    );

    const nameAr = input({ name: 'branch_name_ar', value: editing?.nameAr ?? '' });
    const nameEn = input({ name: 'branch_name_en', value: editing?.nameEn ?? '' });
    const lat = input({ name: 'branch_lat', type: 'number', step: 'any', value: editing?.latitude ?? '', placeholder: '30.0444' });
    const lng = input({ name: 'branch_lng', type: 'number', step: 'any', value: editing?.longitude ?? '', placeholder: '31.2357' });
    const radius = input({ name: 'branch_radius', type: 'number', value: editing?.geofenceRadiusM ?? 50 });
    const useMine = h(
      'button',
      {
        class: 'btn ghost sm',
        onclick: () => {
          if (!navigator.geolocation) return toast(t('set.labNoGeo'), 'error', 5000);
          useMine.disabled = true;
          navigator.geolocation.getCurrentPosition(
            (position) => {
              lat.value = position.coords.latitude.toFixed(6);
              lng.value = position.coords.longitude.toFixed(6);
              toast(`${t('set.labAccuracy')}: ${Math.round(position.coords.accuracy)} ${t('set.meters')}`, 'success', 5000);
              useMine.disabled = false;
            },
            () => {
              toast(t('set.labGeoDenied'), 'error', 5000);
              useMine.disabled = false;
            },
            { enableHighAccuracy: true, timeout: 10000 },
          );
        },
      },
      t('set.labUseMine'),
    );
    const save = h(
      'button',
      {
        class: 'btn primary sm',
        onclick: async () => {
          const payload = {
            name_ar: nameAr.value.trim(),
            name_en: nameEn.value.trim(),
            latitude: lat.value === '' ? null : Number(lat.value),
            longitude: lng.value === '' ? null : Number(lng.value),
            geofence_radius_m: Number(radius.value || 50),
          };
          try {
            if (editing) await api.saveBranch(editing.id, payload);
            else await api.createBranch(payload);
            toast(t(editing ? 'common.saved' : 'set.branchAdded'), 'success');
            // The other pages pick a branch from the list loaded at sign-in.
            Object.assign(ctx.meta, await api.meta());
            await Promise.all([paintBranches(), paintKiosk()]);
          } catch (error) {
            toast(error.message, 'error', 5000);
          }
        },
      },
      t(editing ? 'common.save' : 'set.branchAdd'),
    );
    const form = h(
      'div',
      { class: 'grid', style: { gap: '8px', marginBlockStart: '10px' } },
      h('b', {}, editing ? `${t('common.edit')}: ${i18n.pick(editing, 'name')}` : t('set.branchNew')),
      h('div', { class: 'field-row' }, field(t('shifts.nameAr'), nameAr), field(t('shifts.nameEn'), nameEn)),
      h('div', { class: 'field-row' }, field(t('set.labLat'), lat), field(t('set.labLng'), lng)),
      h('div', { class: 'field-row' }, field(t('set.labRadius'), radius), h('div', { class: 'field' }, h('label', {}, '\u00a0'), useMine)),
      h(
        'div',
        { class: 'btn-row' },
        save,
        editing ? h('button', { class: 'btn ghost sm', onclick: () => paintBranches() }, t('common.cancel')) : null,
      ),
    );
    box.replaceChildren(...rows, form);
    if (editing) nameAr.focus();
  }
  paintBranches();

  return h(
    'div',
    {},
    pageHead({ title: t('set.title'), sub: t('set.sub') }),
    tabbed({
      key: 'settings',
      tabs: [
        { id: 'attendance', label: t('nav.attendanceShort'), body: [attendanceCard, branchCard, shiftsCard, kioskCard] },
        { id: 'leave', label: t('set.tab.leave'), body: [leaveCard, entitlementCard, holidaysCard] },
        { id: 'pay', label: t('nav.pay'), body: [insuranceCard, penaltiesCard] },
        { id: 'approvals', label: t('set.tab.approvals'), body: [chainCard, notifyCard] },
        { id: 'users', label: t('nav.accounts'), body: [rolesCard, usersCard] },
      ],
    }),
  );
}
