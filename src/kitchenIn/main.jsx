import React, { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import KitchenInApp from './KitchenInApp.jsx';

createRoot(document.getElementById('kitchen-in-root')).render(
  <StrictMode>
    <KitchenInApp />
  </StrictMode>
);
