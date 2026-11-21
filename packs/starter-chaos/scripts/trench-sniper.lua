function on_play(ctx, self, target)
  if not target then return end
  ctx:damage(target, 2)
  ctx:emit_vfx("hit_slash", { targetId = target.instanceId })
end
