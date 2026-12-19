import { Injectable, signal } from '@angular/core';
@Injectable()
export class CartService { items = signal([]); }
