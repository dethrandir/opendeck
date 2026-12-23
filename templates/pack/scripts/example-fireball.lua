function on_play(ctx, self, target)
  if not target or not target.row then return end
  local enemy = ctx:opponent(self.owner)
  for _, unit in ipairs(ctx:units({ side = enemy, row = target.row })) do
    ctx:damage(unit, 2)
  end
  ctx:emit_vfx("meteor", { side = enemy, row = target.row })
end
