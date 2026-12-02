<script setup lang="ts">
import { ref } from 'vue'
import EventTable from '../components/EventTable.vue'

const filter = ref('')
const limit = ref(100)
const types = ['granted', 'denied', 'button_press', 'state_change', 'offline', 'alarm']
</script>

<template>
  <div class="p">
    <div class="lb">
      <span>Dziennik zdarzeń</span>
      <div class="inline-fields">
        <select v-model="filter" aria-label="Typ zdarzenia"><option value="">Wszystkie</option><option v-for="type in types" :key="type">{{ type }}</option></select>
        <select v-model.number="limit" aria-label="Limit zdarzeń"><option :value="100">100</option><option :value="500">500</option></select>
      </div>
    </div>
    <EventTable :limit="limit" :filter="filter" />
  </div>
</template>
