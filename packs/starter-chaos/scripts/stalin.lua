function on_play(ctx, self)
  local allies = ctx:units({ side = self.owner })
  for _, ally in ipairs(allies) do
    ctx:clear_negative_statuses(ally)
    ctx:heal_full(ally)
  end

  local historicals = ctx:units({ side = self.owner, tag = "historical" })
  if #historicals >= 3 then
    for _, h in ipairs(historicals) do
      ctx:boost(h, 1)
    end
  end

  ctx:emit_vfx("rally_wave", { side = self.owner })
end
