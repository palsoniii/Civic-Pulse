import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import { Console } from './Console';
import { System } from './System';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Console />
    <System />
  </StrictMode>
);
