function on_active(ctx, self, target)
  if not target then return end
  ctx:boost(target, 2)
  if ctx:has_tag(target, "historical") then
    ctx:give_armor(target, 1)
  end
  ctx:emit_vfx("boost_spark", { targetId = target.instanceId })
end
