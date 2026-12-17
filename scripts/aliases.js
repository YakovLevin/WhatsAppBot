#!/usr/bin/env node
// Manage nicknames used by the chat search and the prompt ("דנה" -> "Dana").
// Stored in bot.db (not in git). Changes apply immediately, no restart needed.
//
//   node scripts/aliases.js list
//   node scripts/aliases.js add <alias> <WhatsApp name...>    e.g.  add דנה Dana
//   node scripts/aliases.js remove <alias>
//
// From the phone:  $ node ~/WhatsAppBot/scripts/aliases.js add דנה Dana

const { q, closeDb } = require('../src/db');
const { normalize } = require('../src/hebrew');

const [command, alias, ...nameParts] = process.argv.slice(2);
const key = normalize(alias || '').trim();
const name = nameParts.join(' ').trim();

try {
  if (command === 'add' && key && name) {
    q.upsertAlias.run(key, name);
    console.log(`added: ${key} = ${name}`);
  } else if (command === 'remove' && key) {
    const { changes } = q.deleteAlias.run(key);
    console.log(changes ? `removed: ${key}` : `no such alias: ${key}`);
  } else if (!command || command === 'list') {
    const rows = q.allAliases.all();
    console.log(rows.length ? rows.map(r => `${r.alias} = ${r.name}`).join('\n') : '(no aliases)');
  } else {
    console.log('usage: aliases.js list | add <alias> <WhatsApp name> | remove <alias>');
    process.exitCode = 1;
  }
} finally {
  closeDb();
}
