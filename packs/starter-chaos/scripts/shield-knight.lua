function on_play(ctx, self, target)
  if not target then return end
  ctx:add_status(target, "shield", 1)
  ctx:boost(target, 2)
  ctx:emit_vfx("shield_pop", { targetId = target.instanceId })
end
