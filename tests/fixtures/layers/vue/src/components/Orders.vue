<script setup lang="ts">
import { orders } from '../api/orders';
import { cents } from '../utils/amount';
</script>
<template><button @click="orders">{{ cents(10) }}</button></template>
