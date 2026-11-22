const required = ['NEANDER_PROJECT_URL', 'NEANDER_ACCOUNT_EMAIL'];
const missing = required.filter((key) => !process.env[key]);
const result = missing.length ? { status: 'Blocked', missing, reason: 'This workspace has no connected Neander project/account credentials; no import or publish was attempted.' } : { status: 'Ready', projectUrl: process.env.NEANDER_PROJECT_URL, accountEmail: process.env.NEANDER_ACCOUNT_EMAIL };
console.log(JSON.stringify(result, null, 2));
process.exit(missing.length ? 2 : 0);
