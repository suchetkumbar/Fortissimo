import { usePath } from './app/router.tsx';
import { FeatureCheckScreen } from './screens/FeatureCheckScreen.tsx';
import { HomeScreen } from './screens/HomeScreen.tsx';

export function App() {
  const path = usePath();
  if (path === '/check') return <FeatureCheckScreen />;
  return <HomeScreen />;
}
