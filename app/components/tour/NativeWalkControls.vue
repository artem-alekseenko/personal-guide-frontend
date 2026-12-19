<script setup lang="ts">
import { shallowRef, watch } from "vue";
import type { WalkView } from "#shared/types/nativeWalk";
const props = defineProps<{
  view: WalkView;
  blocked: boolean;
  nextPending: boolean;
  finishBlocked?: boolean;
}>();
const emit = defineEmits<{
  next: [];
  finish: [];
  ask: [question: string];
}>();
const question = shallowRef("");
const elapsedSeconds = shallowRef(0);
watch(
  () => props.nextPending,
  (pending, _, onCleanup) => {
    elapsedSeconds.value = 0;
    if (!pending) return;
    const startedAt = performance.now();
    const timer = setInterval(() => {
      elapsedSeconds.value = Math.floor((performance.now() - startedAt) / 1000);
    }, 1000);
    onCleanup(() => clearInterval(timer));
  },
  { immediate: true },
);

function ask() {
  if (question.value.trim()) emit("ask", question.value.trim());
}
</script>
<template>
  <div class="grid min-w-0 gap-4">
    <div
      v-if="view.started"
      class="grid grid-cols-1 gap-2"
      role="group"
      :aria-label="$t('nativeWalk.walkControls')"
    >
      <PGButton
        :disabled="blocked"
        :loading="nextPending"
        :aria-busy="nextPending"
        @click="emit('next')"
      >
        {{
          nextPending
            ? $t("nativeWalk.preparingPassage", { seconds: elapsedSeconds })
            : $t("nativeWalk.nextStep")
        }}
      </PGButton>
      <PGButton
        :disabled="finishBlocked ?? blocked"
        color="neutral"
        variant="ghost"
        @click="emit('finish')"
        >{{ $t("nativeWalk.finish") }}</PGButton
      >
    </div>
    <form class="grid gap-3" @submit.prevent="ask">
      <textarea
        id="walk-question"
        :aria-label="$t('nativeWalk.question')"
        :placeholder="$t('nativeWalk.question')"
        v-model="question"
        maxlength="4000"
        rows="3"
        class="border-default bg-default w-full rounded-lg border p-3"
        :disabled="blocked || !view.started"
      />
      <PGButton
        type="submit"
        :disabled="
          blocked ||
          !question.trim() ||
          !view.started ||
          !!view.active_delivery ||
          view.paused
        "
        >{{ $t("nativeWalk.ask") }}</PGButton
      >
    </form>
  </div>
</template>
