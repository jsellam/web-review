import './styles/tokens.css';
import './styles/reset.css';
import './styles/diff-theme.css';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { ThemeProvider } from './theme.js';
import { createApi, readToken } from './api/client.js';
import { persistDrafts } from './state/persist.js';

const root = createRoot(document.getElementById('root')!);

try {
  const token = readToken(window.location.search);
  persistDrafts(token);
  root.render(
    <ThemeProvider>
      <App api={createApi(token)} />
    </ThemeProvider>,
  );
} catch (error) {
  root.render(<p>{error instanceof Error ? error.message : 'failed to start'}</p>);
}
