function on_active(ctx, self, target)
  if not target then return end
  ctx:boost(target, 3)
  ctx:give_armor(target, 2)
  ctx:emit_vfx("shield_pop", { targetId = target.instanceId })
end
