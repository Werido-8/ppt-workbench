import React from 'react';
import { createRoot } from 'react-dom/client';
import './tokens.css';
import './styles.css';
import { initTheme } from './theme';
import { App } from './App';

initTheme();

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
