<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import Tile from '../components/Tile.vue'
import { dailyHeatKey, devices } from '../devices'
import { calendarDay, dateInput, dayMonth, number } from '../format'
import { api } from '../services/api'
import { matchingValue, panel } from '../stores/panel'
import type { HeatReading } from '../types'

const readings = ref<HeatReading[]>([])
const loading = ref(true)
const failed = ref(false)
const meter = computed(() => panel.devices[devices.heat])
const today = computed(() => readings.value.find(row => row.day === dateInput())?.energy_used_kwh ?? matchingValue(meter.value, dailyHeatKey))
const yesterday = computed(() => readings.value.find(row => row.day === calendarDay(dateInput(), -1))?.energy_used_kwh)
const maximum = computed(() => Math.max(1, ...readings.value.map(row => row.energy_used_kwh)))
const minimumDays = 7
const slots = computed(() => {
  if (!readings.value.length) return []
  const byDay = new Map(readings.value.map(row => [dateInput(row.day), row.energy_used_kwh]))
  const last = dateInput()
  const first = [...byDay.keys(), calendarDay(last, 1 - minimumDays)].sort()[0]
  const days: { day: string; value?: number }[] = []
  for (let day = first; day <= last; day = calendarDay(day, 1)) days.push({ day, value: byDay.get(day) })
  return days
})

onMounted(async () => {
  try {
    readings.value = (await api.heat(calendarDay(dateInput(), -29))).sort((a, b) => a.day.localeCompare(b.day))
  } catch {
    failed.value = true
  } finally {
    loading.value = false
  }
})
</script>

<template>
  <div class="g c3">
    <Tile label="Dziś" :value="number(today)" unit="kWh" />
    <Tile label="Wczoraj" :value="number(yesterday)" unit="kWh" />
    <Tile label="Odczyty" :value="readings.length" detail="ostatnie 30 dni" />
  </div>
  <div class="p">
    <div class="lb"><span>Dzienne zużycie</span><span>kWh · 30 dni</span></div>
    <p v-if="loading || !readings.length" class="field-status">{{ loading ? 'ładowanie…' : failed ? 'Błąd pobierania danych' : 'brak danych z ciepłomierza' }}</p>
    <template v-else>
      <div class="bars">
        <i
          v-for="slot in slots"
          :key="slot.day"
          :class="{ empty: slot.value == null, now: slot.day === dateInput() }"
          :style="slot.value == null ? undefined : { height: slot.value / maximum * 100 + '%' }"
          :title="dayMonth(slot.day) + ': ' + (slot.value == null ? 'brak danych' : number(slot.value) + ' kWh')"
        ></i>
      </div>
      <div class="ax"><span>{{ dayMonth(slots[0].day) }}</span><span>{{ dayMonth(slots[slots.length - 1].day) }}</span></div>
    </template>
  </div>
</template>
