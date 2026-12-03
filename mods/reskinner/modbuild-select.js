'use strict';
/* Float32 neighbor ties in LUK.GG Studio modbuild.py (MIT) reach NumPy argpartition.
 * Replay the Windows x86 four-lane index order only when an equal-distance boundary
 * could select a different edit value. Based on numpy/x86-simd-sort (BSD-3-Clause).
 *
 * BSD 3-Clause License
 * 
 * Copyright (c) 2022, Intel. All rights reserved.
 * 
 * Redistribution and use in source and binary forms, with or without
 * modification, are permitted provided that the following conditions are met:
 * 
 * 1. Redistributions of source code must retain the above copyright notice, this
 *    list of conditions and the following disclaimer.
 * 
 * 2. Redistributions in binary form must reproduce the above copyright notice,
 *    this list of conditions and the following disclaimer in the documentation
 *    and/or other materials provided with the distribution.
 * 
 * 3. Neither the name of the copyright holder nor the names of its
 *    contributors may be used to endorse or promote products derived from
 *    this software without specific prior written permission.
 * 
 * THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS "AS IS"
 * AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT LIMITED TO, THE
 * IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR A PARTICULAR PURPOSE ARE
 * DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT HOLDER OR CONTRIBUTORS BE LIABLE
 * FOR ANY DIRECT, INDIRECT, INCIDENTAL, SPECIAL, EXEMPLARY, OR CONSEQUENTIAL
 * DAMAGES (INCLUDING, BUT NOT LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR
 * SERVICES; LOSS OF USE, DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER
 * CAUSED AND ON ANY THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY,
 * OR TORT (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
 * OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
 */

/* The local network preserves an equal key at each comparator. Larger groups
 * compare the opposite ends first, then clean each half with decreasing strides. */
function network(indices, distances, start, end) {
  const n = end - start;
  const size = Math.max(4, 2 ** Math.ceil(Math.log2(n)));
  const lanes = new Int32Array(size).fill(-1);
  lanes.set(indices.subarray(start, end));
  const value = (id) => id < 0 ? Infinity : distances[id];
  function exchange(i, j) {
    if (value(lanes[i]) <= value(lanes[j])) return;
    const temp = lanes[i];
    lanes[i] = lanes[j];
    lanes[j] = temp;
  }
  for (let width = 2; width <= size; width *= 2) {
    for (let block = 0; block < size; block += width) {
      for (let i = 0; i < width / 2; i++) exchange(block + i, block + width - 1 - i);
      for (let stride = width / 4; stride >= 1; stride /= 2) {
        for (let i = 0; i < width; i++) if (!(i & stride)) exchange(block + i, block + i + stride);
      }
    }
  }
  indices.set(lanes.subarray(0, n), start);
}

/* Partition 16 input indices at a time. Within each four-lane group, the
 * indices written from the low end advance and those written from the high end retreat. */
function partition(indices, d, start, end, pivot) {
  let min = Infinity, max = -Infinity;
  let left = start, right = end;
  for (let n = (right - left) % 16; n > 0; n--) {
    const id = indices[left], value = d[id];
    min = Math.min(min, value);
    max = Math.max(max, value);
    if (value < pivot) left++;
    else {
      indices[left] = indices[--right];
      indices[right] = id;
    }
  }
  const first = indices.slice(left, left + 16);
  const last = indices.slice(right - 16, right);
  let low = left, high = right;
  left += 16;
  right -= 16;
  const block = new Int32Array(16);
  function distribute(group) {
    for (const id of group) {
      const value = d[id];
      min = Math.min(min, value);
      max = Math.max(max, value);
      if (value < pivot) indices[low++] = id;
      else indices[--high] = id;
    }
  }
  while (left < right) {
    if (high - right < left - low) {
      right -= 16;
      block.set(indices.subarray(right, right + 16));
    } else {
      block.set(indices.subarray(left, left + 16));
      left += 16;
    }
    distribute(block);
  }
  distribute(first);
  distribute(last);
  return { cut: low, min, max };
}

function select(distances, count) {
  const indices = Int32Array.from(distances, (_, i) => i);
  let start = 0, end = indices.length;
  let attempts = 2 * Math.floor(Math.log2(end));
  const kth = count - 1;
  while (end - start > 256 && attempts-- > 0) {
    const gap = Math.floor((end - 1 - start) / 4);
    const candidates = [1, 2, 3, 4].map((i) => distances[indices[start + gap * i]]);
    candidates.sort((a, b) => a - b);
    const pivot = candidates[2];
    const { cut, min, max } = partition(indices, distances, start, end, pivot);
    if (kth < cut && pivot !== min) end = cut;
    else if (kth >= cut && pivot !== max) start = cut;
    else return indices.subarray(0, count);
  }
  if (end - start <= 256) network(indices, distances, start, end);
  else indices.subarray(start, end).sort((a, b) => distances[a] - distances[b]);
  return indices.subarray(0, count);
}

module.exports = { select };
