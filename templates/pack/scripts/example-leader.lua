function on_active(ctx, self, target)
  if not target then return end
  ctx:damage(target, 2)
  ctx:emit_vfx("lightning", { targetId = target.instanceId })
end
