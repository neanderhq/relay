import { redirect } from 'next/navigation';

// The recovery email moved into Settings. Old links still arrive there.
export default function RecoverySettingsPage() { redirect('/settings'); }
