// Damage Taken Check
// Pass Criteria:
//   player_dmg_taken ≤ roster_avg_dmg_taken * 1.20

const SPEC_ID_TO_NAME = {
  71:'Arms',72:'Fury',73:'Protection',
  65:'Holy',66:'Protection',70:'Retribution',
  253:'Beast Mastery',254:'Marksmanship',255:'Survival',
  259:'Assassination',260:'Outlaw',261:'Subtlety',
  256:'Discipline',257:'Holy',258:'Shadow',
  250:'Blood',251:'Frost',252:'Unholy',
  262:'Elemental',263:'Enhancement',264:'Restoration',
  62:'Arcane',63:'Fire',64:'Frost',
  265:'Affliction',266:'Demonology',267:'Destruction',
  268:'Brewmaster',269:'Windwalker',270:'Mistweaver',
  102:'Balance',103:'Feral',104:'Guardian',105:'Restoration',
  577:'Havoc',581:'Vengeance',
  1467:'Devastation',1468:'Preservation',1473:'Augmentation'
};

const HEALER_SPECS = new Set(['Holy','Discipline','Restoration','Mistweaver','Preservation']);
const TANK_SPECS   = new Set(['Protection','Blood','Guardian','Brewmaster','Vengeance']);

const fmt = n => Math.round(n || 0).toLocaleString();
const fmt2 = n => (n || 0).toFixed(2);

getComponent = () => {
  const fights = reportGroup.fights || [];
  if (fights.length !== 1) {
    return { component: 'EnhancedMarkdown', props: { content: 'Please select a single fight.' } };
  }
  const fight = fights[0];
  const fightMs = Math.max(1, (fight.endTime || 0) - (fight.startTime || 0));
  const fightSecs = fightMs / 1000;

  // --- actor + spec/role helpers
  const actors = (reportGroup.actors || []).filter(a => a.type === 'Player');
  const byId   = new Map(actors.map(a => [a.id, a]));
  const byName = new Map(actors.map(a => [a.name, a]));

  const classById = new Map();
  for (const ci of (fight.combatantInfoEvents || [])) {
    const id = ci?.source?.id, cls = ci?.source?.subType;
    if (id && cls) classById.set(id, cls);
  }

  const specOf = (actorOrName) => {
    const actor = typeof actorOrName === 'string' ? byName.get(actorOrName) : actorOrName;
    if (!actor) return 'Unknown';
    try {
      const v = fight.specForPlayer?.(actor);
      if (v == null) return 'Unknown';
      return SPEC_ID_TO_NAME[v] || String(v);
    } catch { return 'Unknown'; }
  };

  const labelFor = (name) => {
    const actor = byName.get(name);
    const cls = actor ? (classById.get(actor.id) || actor.subType) : null;
    const spec = specOf(name);
    return cls ? `<ActorIcon type="${cls}-${spec}">${name}</ActorIcon>` : name;
  };

  // report roles first
  const roleByName = new Map();
  const fp = (typeof fight.friendlyParticipants === 'function')
    ? (fight.friendlyParticipants() || [])
    : (fight.friendlyParticipants || []);
  for (const p of fp) if (p?.type === 'Player' && p.role) roleByName.set(p.name, p.role);
  for (const ci of (fight.combatantInfoEvents || [])) {
    const nm = ci?.source?.name, role = ci?.source?.role;
    if (nm && role && !roleByName.has(nm)) roleByName.set(nm, role);
  }
  const resolveRole = (name) => {
    const r = roleByName.get(name);
    if (r) return r;
    const s = specOf(name);
    if (HEALER_SPECS.has(s)) return 'Healer';
    if (TANK_SPECS.has(s))   return 'Tank';
    return 'DPS';
  };

  // --- damageTakenEntries: handle both object-with-entries and direct array
  let dd = null;
  try {
    dd = reportGroup.damageTakenEntries({ fights: [fight] });
  } catch (_) {
    try { dd = reportGroup.damageTakenEntries(); } catch (_2) { dd = null; }
  }

  let entries = [];
  if (dd) {
    if (Array.isArray(dd)) {
      entries = dd;
    } else if (Array.isArray(dd.entries)) {
      entries = dd.entries;
    }
  }

  if (!entries.length) {
    return { component: 'EnhancedMarkdown', props: { content: 'No player damage taken entries found for this fight.' } };
  }

  // Some environments add fightId on entries; filter to current fight if present
  const fightId = fight.idInReport;
  if (entries[0] && entries[0].fightId != null) {
    entries = entries.filter(e => e.fightId === fightId);
  }

  // Normalize to { actorId, name, amount }
  const rowsRaw = [];
  for (const e of entries) {
    const act = (e.entry?.id || e.entry?.name) ? e.entry
               : (e.actor?.id || e.actor?.name) ? e.actor
               : null;
    if (!act) continue;

    const a = byId.get(act.id) || byName.get(act.name);
    if (!a || a.type !== 'Player') continue;

    const name = a.name || act.name;
    if (!name) continue;

    // total damage taken from entry
    const total = (typeof e.amount === 'number') ? e.amount : 0;
    rowsRaw.push({ id: a.id, name, total });
  }

  if (!rowsRaw.length) {
    return { component: 'EnhancedMarkdown', props: { content: 'No player damage taken rows produced from entries.' } };
  }

  // Use TOTAL damage taken for gate (keep property name `dps` to preserve structure)
  const rowsWithDps = rowsRaw.map(r => ({
    ...r,
    dps: r.total,               // <-- total damage taken (not per second)
    role: resolveRole(r.name)
  }));

  // Split by role (exclude tanks from roster & table)
  const dpsOnly   = rowsWithDps.filter(r => r.role !== 'Tank'); // DPS + Healers included
  const tanksOnly = []; // not used

  // Metrics for damage taken gate (averaging TOTALS, not per second)
  const rosterAvgDps   = dpsOnly.length ? dpsOnly.reduce((s,r)=>s+r.dps,0) / dpsOnly.length : 0; // avg total dmg taken (no tanks)
  const highestTankDps = 0; // not used
  const required       = rosterAvgDps * 1.20; // player_total_dmg_taken ≤ roster_avg_total * 1.20

  // Failing list: players whose TOTAL damage taken exceeds the threshold
  const failing = dpsOnly
    .filter(r => r.dps > required)
    .sort((a,b) => b.dps - a.dps) // highest offenders first
    .map(r => ({
      player: labelFor(r.name),
      dps: fmt(r.dps),           // displays TOTAL damage taken
      required: fmt(required),
      delta: fmt(r.dps - required)
    }));

  const summary = {
    component: 'EnhancedMarkdown',
    props: {
      content:
        `# Damage Taken Check\n` +
        `Players listed here have failed to meet the damage taken requirement for this encounter. Tanks are excluded from average calculations.\n\n` + 
        `player ≤ (roster_average * 1.20)\n\n` +
        `- **Avg Damage Taken:** ${fmt(rosterAvgDps)}\n` +
        `- **Threshold:** ${fmt(required)}\n<Divider>`
    }
  };

  const body = failing.length
    ? {
        component: 'Table',
        props: {
          columns: {
            title: {
              header: "Damage Taken Check",
              columns: {
                player:   { header: 'Player' },
                dps:      { header: 'Damage Taken', textAlign: 'right' },
                delta:    { header: 'Delta', textAlign: 'right' }
              }
            }
          },
          data: failing
        }
      }
    : { component: 'EnhancedMarkdown', props: { content: '✅ All eligible players are within total damage taken threshold.' } };

  return {
    component: 'Flex',
    props: {
      direction: 'column',
      gap: 8,
      divs: [
        { data: summary },
        { data: body }
      ]
    }
  };
};
