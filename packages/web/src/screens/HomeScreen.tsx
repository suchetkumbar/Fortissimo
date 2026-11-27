import { PROTOCOL_VERSION } from '@fortissimo/core';
import { Link } from '../app/router.tsx';

export function HomeScreen() {
  return (
    <main className="screen screen--center">
      <h1>Fortissimo</h1>
      <p className="muted">Every device in the room, one sound system.</p>
      <Link to="/check" className="button button--primary">
        Check this device
      </Link>
      <p className="muted small">Protocol v{PROTOCOL_VERSION}</p>
    </main>
  );
}
