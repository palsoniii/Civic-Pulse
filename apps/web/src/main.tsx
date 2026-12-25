import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';
import { restoreSession } from '@/api/client';

const root = document.getElementById('root');
if (!root) throw new Error('Root element not found');

void restoreSession();

createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>
);
