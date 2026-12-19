import React, { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import WaiterApp from './WaiterApp.jsx';

createRoot(document.getElementById('waiter-root')).render(
  <StrictMode>
    <WaiterApp />
  </StrictMode>
);
