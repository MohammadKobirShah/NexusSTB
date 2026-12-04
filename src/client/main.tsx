import React from 'react';
import ReactDOM from 'react-dom/client';
import { App } from './App';
import { installGlobalAudioUnlocker } from './audioUnlocker';
import './index.css';

installGlobalAudioUnlocker();

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
