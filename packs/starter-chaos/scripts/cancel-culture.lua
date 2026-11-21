function on_play(ctx, self, target)
  if not target then return end
  ctx:add_status(target, "locked", 1)
  ctx:damage(target, 3)
  ctx:emit_vfx("lock_chain", { targetId = target.instanceId })
end
