import { PROTOCOL_VERSION } from '@fortissimo/core';

export function App() {
  return (
    <main className="screen">
      <h1>Fortissimo</h1>
      <p className="status">Protocol v{PROTOCOL_VERSION}</p>
    </main>
  );
}
