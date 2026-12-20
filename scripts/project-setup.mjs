import {readFile, writeFile} from 'node:fs/promises';
import {loadSetupManifest} from './delivery/base/setup-manifest.mjs';
import {packagingConfig} from './delivery/base/package.mjs';

// Author the direct installer's form once. It consumes passwords on loopback
// before writing Worker settings. Import treats each secret as a binding.
const config = JSON.parse(await readFile('scripts/delivery/base/packaging.json'));
const {setup} = packagingConfig(config);
const inputs = config.artifact.specInputs;
const local = {manifestFile: 'scripts/installer/rer-setup.json'};
const {manifest} = await loadSetupManifest(process.cwd(), local, inputs.mail);
const members = manifest.fields.find(field => field.name === 'ONCALL_MEMBERS');
if (members?.kind !== 'secret' || members.required !== false || members.input !== 'entered' || members.group !== 'workspace-accounts')
  throw Error('ONCALL_MEMBERS must remain an optional private local answer.');
if (setup?.manifestFile !== 'rer-setup.json' || [...inputs.secretNames, ...inputs.optionalSecretNames, ...inputs.publicVariableNames].includes(members.name))
  throw Error('Project delivery must use rer-setup.json and exclude ONCALL_MEMBERS.');

manifest.fields = manifest.fields.filter(field => field !== members);
manifest.groups = manifest.groups.filter(group => group.id !== members.group);
const bytes = JSON.stringify(manifest, null, 2) + '\n';
if (process.argv[1] === import.meta.filename && process.argv[2] === '--write')
  await writeFile(setup.manifestFile, bytes);
if (await readFile(setup.manifestFile, 'utf8') !== bytes)
  throw Error('Run node scripts/project-setup.mjs --write and refresh the edition lock.');
await loadSetupManifest(process.cwd(), setup, inputs.mail);
