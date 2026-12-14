import { redirect } from 'next/navigation';
import { SignInForm } from '../../components/SignInForm';
import { getServerMe } from '../../server/session';

export default async function SignInPage() {
  const me = await getServerMe();
  if (me) redirect('/');
  return <SignInForm />;
}
