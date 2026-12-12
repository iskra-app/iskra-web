<!--
  Лицо чата. У группы без своей картинки — «гроздь» лиц собеседников и своё, как
  `FaceCluster` нативной Искры: до четырёх других и я. Места и доли — оттуда же.
-->
<script lang="ts">
  import Avatar, { type FaceMode } from './Avatar.svelte';

  export interface Face {
    seed: string;
    name: string;
    photo?: string;
  }

  interface Props {
    name: string;
    seed?: string;
    photo?: string;
    /** Собеседники группы — без меня. */
    faces?: Face[];
    me?: Face;
    shape?: 'circle' | 'square';
    mode?: FaceMode;
  }
  let { name, seed, photo, faces = [], me, shape = 'circle', mode = 'creatures' }: Props = $props();

  const cluster = $derived(me && !photo && shape === 'circle' ? [...faces.filter(face => face.seed !== me.seed).slice(0, 4), me] : []);
  const places = [
    [[0.5, 0.5]],
    [[0.34, 0.39], [0.66, 0.61]],
    [[0.5, 0.31], [0.31, 0.62], [0.69, 0.62]],
    [[0.32, 0.32], [0.68, 0.32], [0.32, 0.68], [0.68, 0.68]],
    [[0.35, 0.28], [0.65, 0.28], [0.24, 0.55], [0.76, 0.55], [0.5, 0.71]],
  ];
  const sizes = [0.65, 0.55, 0.49, 0.44, 0.38];
</script>

{#if cluster.length}
  <span class="cluster" aria-hidden="true">
    {#each cluster as face, i (face.seed)}
      {@const [x, y] = places[cluster.length - 1]![i]!}
      <span class="slot" style:--x={x} style:--y={y} style:--scale={sizes[cluster.length - 1]}>
        <Avatar name={face.name} seed={face.seed} photo={face.photo} mode="creatures" />
      </span>
    {/each}
  </span>
{:else}
  <Avatar {name} {seed} {photo} {shape} mode={me ? 'creatures' : mode} />
{/if}

<style>
  .cluster {
    position: relative;
    display: inline-block;
    flex: none;
    width: var(--avatar-size, var(--size-room-avatar));
    height: var(--avatar-size, var(--size-room-avatar));
    border-radius: var(--radius-circle);
    overflow: hidden;
    background: light-dark(#dedede, #3b3b3b);
  }
  .slot {
    position: absolute;
    width: calc(100% * var(--scale));
    height: calc(100% * var(--scale));
    left: calc(100% * var(--x));
    top: calc(100% * var(--y));
    transform: translate(-50%, -50%);
    --avatar-size: 100%;
    display: flex;
  }
</style>
