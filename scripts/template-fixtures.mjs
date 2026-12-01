import { createHash } from 'node:crypto';
export const seedId = key => { const h = createHash('sha256').update('relay-template-v1:' + key).digest('hex'); return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`; };
export const companyId = seedId('company');
export const people = [
  ['admin', 'Avery Chen', 'admin'], ['manager', 'Maya Singh', 'it_manager'],
  ['technician', 'Noor Patel', 'technician'], ['approver', 'Sam Rivera', 'approver'],
  ['jordan', 'Jordan Lee', 'requester'], ['alex', 'Alex Morgan', 'requester'],
].map(([key, name, role]) => ({ id: seedId('person:' + key), key, name, role, email: key + '@relay.test' }));
export const ticketData = [
  ['Laptop display flickers during meetings', 'The external monitor flickers when the video call starts.', 'open', 'p2', 'jordan'],
  ['New design software access', 'Please enable the approved design application for the brand team.', 'in_progress', 'p3', 'alex'],
  ['VPN connection drops after sleep', 'Reconnecting works, but the connection drops after the laptop wakes.', 'pending', 'p2', 'jordan'],
  ['Replace a worn charging cable', 'The replacement cable has arrived and is ready for collection.', 'resolved', 'p4', 'alex'],
  ['Meeting room audio is quiet', 'The Cedar room microphone needs a level check before next week.', 'open', 'p3', 'alex'],
  ['Join the studio Wi-Fi network', 'The employee followed the setup article and confirmed access.', 'closed', 'p4', 'jordan'],
].map(([subject, description, status, priority, requester], i) => ({ id: seedId('ticket:' + i), subject, description, status, priority, requesterId: people.find(p => p.key === requester).id }));
export const articles = [
  ['Connect to studio Wi-Fi', 'Choose Juniper Staff, then sign in with your work account. Contact the service desk if the network is unavailable.', 'employee'],
  ['Prepare for a new laptop', 'Back up work files, note required software and arrange a handover time with the service desk.', 'employee'],
  ['Video-call troubleshooting', 'Check the selected microphone and speaker, reconnect the display cable and test a short recording.', 'employee'],
  ['Technician handover checklist', 'Review assigned incidents, pending approvals and asset custody before handing over the queue.', 'it_only'],
];
