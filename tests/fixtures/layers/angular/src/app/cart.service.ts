import { Injectable, signal } from '@angular/core';
import { Cart } from './cart.model';
@Injectable()
export class CartService { items = signal(new Cart().items); }
