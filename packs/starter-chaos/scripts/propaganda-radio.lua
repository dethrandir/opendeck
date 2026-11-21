function on_active(ctx, self, target)
  if not target then return end
  ctx:boost(target, 2)
  ctx:emit_vfx("rally_wave", { targetId = target.instanceId })
end
