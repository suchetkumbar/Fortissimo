import { usePath } from './app/router.tsx';
import { FeatureCheckScreen } from './screens/FeatureCheckScreen.tsx';
import { GuestJoinScreen } from './screens/GuestJoinScreen.tsx';
import { HomeScreen } from './screens/HomeScreen.tsx';

const JOIN_PATH = /^\/r\/([A-Za-z0-9_-]{16,128})\/?$/;

export function App() {
  const path = usePath();
  if (path === '/check') return <FeatureCheckScreen />;
  const join = JOIN_PATH.exec(path);
  if (join?.[1] !== undefined) return <GuestJoinScreen roomToken={join[1]} />;
  return <HomeScreen />;
}
