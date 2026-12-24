import React from 'react';
import { createRoot } from 'react-dom/client';
import './tokens.css';
import { initTheme } from './theme';
import { Root } from './Root';

initTheme();

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <Root />
  </React.StrictMode>,
);
