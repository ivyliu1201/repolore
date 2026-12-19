import { place } from './services/place';
import mongoose from 'mongoose';
app.get('/orders', listOrders);
app.post('/orders', req => place(req.body));
